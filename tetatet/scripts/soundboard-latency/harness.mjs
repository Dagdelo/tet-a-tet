// SPDX-License-Identifier: AGPL-3.0-or-later

import {readFile, realpath} from 'node:fs/promises';
import {createServer} from 'node:http';
import {isAbsolute, relative, resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {summarize} from './stats.mjs';

const help = `Usage: node harness.mjs [--no-cache]

Requires SB_API_BASE, SB_GATEWAY_URL, SB_CHANNEL_ID, SB_BOT_TOKENS,
SB_ACCESS_CLIENT_ID and SB_ACCESS_CLIENT_SECRET. See README.md.`;
if (process.argv.slice(2).includes('--help')) {
	console.log(help);
	process.exit(0);
}

const sockets = [];
const timers = [];
let stopping = false;
let fatal;
const fail = (message) => {
	fatal ??= new Error(message);
};
const wait = async (condition, timeout, message) => {
	const deadline = Date.now() + timeout;
	while (!condition()) {
		if (fatal) throw fatal;
		if (Date.now() >= deadline) throw new Error(message);
		await sleep(100);
	}
};

// The probe uses dummy values, never the Access credentials.
async function checkUpgradeHeaders() {
	const server = createServer();
	try {
		await new Promise((ok, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', ok);
		});
		const result = new Promise((ok) => {
			server.once('upgrade', (request, socket) => {
				ok(
					request.headers['cf-access-client-id'] === 'probe-id' &&
						request.headers['cf-access-client-secret'] === 'probe-secret',
				);
				socket.destroy();
			});
		});
		const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`, {
			headers: {'CF-Access-Client-Id': 'probe-id', 'CF-Access-Client-Secret': 'probe-secret'},
		});
		socket.addEventListener('error', () => {});
		const supported = await Promise.race([result, sleep(5000).then(() => false)]);
		if (!supported) throw new Error('Built-in WebSocket did not send Access headers on upgrade');
	} finally {
		server.close();
	}
}

async function main() {
	const args = process.argv.slice(2);
	if (args.some((arg) => arg !== '--no-cache')) throw new Error(help);
	const env = process.env;
	for (const name of [
		'SB_API_BASE',
		'SB_GATEWAY_URL',
		'SB_CHANNEL_ID',
		'SB_BOT_TOKENS',
		'SB_ACCESS_CLIENT_ID',
		'SB_ACCESS_CLIENT_SECRET',
	]) {
		if (!env[name]) throw new Error(`Missing ${name}`);
	}
	await checkUpgradeHeaders();
	const tokenPath = await realpath(env.SB_BOT_TOKENS);
	const repo = await realpath(resolve(import.meta.dirname, '../../..'));
	const inside = relative(repo, tokenPath);
	if (inside === '' || (inside !== '..' && !inside.startsWith('../') && !isAbsolute(inside)))
		throw new Error('Token file must be outside the repo');
	const tokens = (await readFile(tokenPath, 'utf8'))
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter(Boolean);
	if (tokens.length !== 23 || new Set(tokens).size !== 23)
		throw new Error('Token file must contain 23 distinct tokens');
	const access = {
		'CF-Access-Client-Id': env.SB_ACCESS_CLIENT_ID,
		'CF-Access-Client-Secret': env.SB_ACCESS_CLIENT_SECRET,
	};
	const gateway = new URL(env.SB_GATEWAY_URL);
	gateway.searchParams.set('v', '1');
	gateway.searchParams.set('encoding', 'json');
	gateway.searchParams.set('compress', 'none');
	const api = `${env.SB_API_BASE.replace(/\/$/, '')}/tetatet/soundboard/@me`;
	let phase = 'setup';
	const runs = new Map();
	let checkId;
	const checkBots = new Set();
	const warmed = new Set();
	let warmupId;
	const pending = new Set();
	const bots = tokens.map((token, index) => ({
		name: `bot-${String(index + 1).padStart(2, '0')}`,
		token,
		ready: false,
		offset: 0,
		bestRtt: Infinity,
		cache: new Map(),
	}));
	for (const bot of bots) {
		const socket = new WebSocket(gateway, {headers: access});
		sockets.push(socket);
		let sequence = null;
		const send = (op, d) => socket.send(JSON.stringify({op, d}));
		socket.addEventListener('error', () => {
			if (!stopping) fail(`${bot.name}: gateway error`);
		});
		socket.addEventListener('close', () => {
			if (!stopping) fail(`${bot.name}: gateway disconnected`);
		});
		socket.addEventListener('message', (message) => {
			try {
				const frame = JSON.parse(message.data);
				if (frame.s != null) sequence = frame.s;
				if (frame.op === 10) {
					timers.push(
						setInterval(
							() => {
								if (socket.readyState === WebSocket.OPEN) send(1, sequence);
							},
							Math.floor(frame.d.heartbeat_interval * 0.8),
						),
					);
					send(2, {
						token: bot.token,
						properties: {
							os: 'linux',
							browser: 'soundboard-latency',
							device: 'soundboard-latency',
							locale: 'en-US',
							user_agent: 'soundboard-latency',
							browser_version: '1',
							os_version: '',
							build_version: '1',
						},
						flags: 0,
					});
				} else if (frame.op === 1) send(1, sequence);
				else if (frame.op === 7 || frame.op === 9) fail(`${bot.name}: gateway requested reconnect or rejected session`);
				else if (frame.t === 'READY') {
					bot.ready = true;
					send(4, {
						guild_id: null,
						channel_id: env.SB_CHANNEL_ID,
						self_mute: false,
						self_deaf: false,
						self_video: false,
						self_stream: false,
						connection_id: null,
					});
				} else if (frame.t === 'SOUNDBOARD_SOUND_PLAY' && frame.d.channel_id === env.SB_CHANNEL_ID) {
					const event = frame.d;
					if (phase === 'check') {
						checkId ??= event.play_id;
						if (event.play_id === checkId) checkBots.add(bot.name);
					} else if (phase === 'warmup') {
						warmupId ??= event.play_id;
						if (event.play_id !== warmupId || warmed.has(bot.name)) return;
						warmed.add(bot.name);
						const job = (async () => {
							try {
								const response = await fetch(event.url, {headers: access, cache: 'no-store'});
								if (!response.ok) throw new Error();
								bot.cache.set(event.sound.hash, await response.arrayBuffer());
							} catch {
								fail(`${bot.name}: warm-up fetch failed`);
							}
						})();
						pending.add(job);
						job.finally(() => pending.delete(job));
					} else if (phase === 'measure') {
						if (!runs.has(event.play_id) && runs.size < 20)
							runs.set(event.play_id, {issued_at: event.issued_at, rows: [], seen: new Set()});
						const run = runs.get(event.play_id);
						if (!run || run.seen.has(bot.name)) return;
						run.seen.add(bot.name);
						const receive = Date.now() + bot.offset;
						const job = (async () => {
							let status = 'cached';
							let ready = receive;
							if (args.includes('--no-cache') || !bot.cache.has(event.sound.hash)) {
								try {
									const response = await fetch(event.url, {headers: access, cache: 'no-store'});
									status = response.status;
									if (!response.ok) ready = null;
									else {
										const bytes = await response.arrayBuffer();
										ready = Date.now() + bot.offset;
										if (!args.includes('--no-cache')) bot.cache.set(event.sound.hash, bytes);
									}
								} catch {
									status = 'error';
									ready = null;
								}
							}
							const row = {
								play_id: event.play_id,
								bot: bot.name,
								receive_ms: receive,
								ready_ms: ready,
								fetch_status: status,
							};
							run.rows.push(row);
							console.log(JSON.stringify(row));
						})();
						pending.add(job);
						job.finally(() => pending.delete(job));
					}
				}
			} catch {
				fail(`${bot.name}: invalid gateway frame`);
			}
		});
	}
	await wait(() => bots.every((bot) => bot.ready), 30000, 'Gateway READY timeout');
	console.error('Bots connected. Sampling clocks over at least 60 seconds.');
	const start = performance.now();
	for (let i = 0; i < 69; i++) {
		await sleep(Math.max(0, start + (i * 60000) / 68 - performance.now()));
		if (fatal) throw fatal;
		const bot = bots[i % 23];
		const t0 = Date.now();
		const response = await fetch(api, {headers: {...access, Authorization: bot.token}});
		if (!response.ok) throw new Error(`${bot.name}: clock sample HTTP ${response.status}`);
		const body = await response.json();
		const t1 = Date.now();
		if (!Number.isFinite(body.server_time)) throw new Error(`${bot.name}: invalid server clock`);
		if (t1 - t0 < bot.bestRtt) {
			bot.bestRtt = t1 - t0;
			bot.offset = body.server_time - (t0 + t1) / 2;
		}
	}
	await sleep(60000);
	if (fatal) throw fatal;
	phase = 'check';
	console.error('Play one roster-check sound from A now.');
	try {
		await wait(() => checkId !== undefined, 120000, 'No roster-check play received');
		await wait(() => checkBots.size === 23, 15000, 'Roster check failed');
	} catch (error) {
		console.error(
			`Missing bots: ${bots
				.filter((bot) => !checkBots.has(bot.name))
				.map((bot) => bot.name)
				.join(', ')}`,
		);
		throw error;
	}
	console.error(`Roster play ${checkId} reached all bots. Verify the API dispatch line shows recipients: 25.`);
	const input = createInterface({input: process.stdin, output: process.stderr});
	try {
		const answer = await input.question('Type 25 to confirm the API roster: ');
		if (answer.trim() !== '25') throw new Error('API roster not confirmed');
	} finally {
		input.close();
	}
	if (!args.includes('--no-cache')) {
		phase = 'warmup';
		console.error('Play the measured sound once to warm the bots and clients.');
		await wait(() => warmupId !== undefined, 120000, 'No warm-up play received');
		await wait(() => warmed.size === 23 && pending.size === 0, 15000, 'Warm-up did not reach all bots');
		if (fatal) throw fatal;
	}
	phase = 'measure';
	console.error('Play 20 measured sounds now.');
	await wait(
		() => runs.size === 20 && [...runs.values()].every((run) => run.rows.length === 23),
		15 * 60 * 1000,
		'Timed out waiting for 20 complete plays',
	);
	await Promise.all(pending);
	console.log(JSON.stringify({summary: summarize([...runs.values()])}));
	if ([...runs.values()].some((run) => run.rows.some((row) => row.ready_ms === null)))
		throw new Error('One or more fetches failed');
}

try {
	await main();
} catch (error) {
	console.error(`Harness stopped: ${error.message}`);
	process.exitCode = 1;
} finally {
	stopping = true;
	for (const timer of timers) clearInterval(timer);
	for (const socket of sockets) socket.close();
}
