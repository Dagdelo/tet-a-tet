// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	type BackendCheck,
	DEFAULT_TIMING,
	type FailureCount,
	formatDownloadSize,
	ManualInstallRequiredError,
	type PromptDecline,
	resolveTestTiming,
	ShellUpdater,
	type ShellUpdaterTiming,
	type UpdateBackend,
	UpdateHashMismatchError,
	type UpdateOffer,
} from '@electron/main/tetatet/ShellUpdater';
import {describe, expect, it} from 'vitest';

const HOUR = 60 * 60_000;
const V1: UpdateOffer = {version: '2026.1105.120000', label: 'v1.2.0', downloadBytes: 9_800_000};
const V2: UpdateOffer = {version: '2026.1110.120000', label: 'v1.2.1', downloadBytes: 9_100_000};

function flush(): Promise<void> {
	return new Promise((resolve) => setImmediate(resolve));
}

interface Deferred<T> {
	readonly promise: Promise<T>;
	resolve(value: T): void;
	reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return {promise, resolve, reject};
}

class FakeClock {
	time = 1_000_000;
	private nextId = 1;
	private readonly timers = new Map<number, {at: number; callback: () => void}>();

	now = (): number => this.time;
	random = (): number => 0.5;
	setTimeout = (callback: () => void, ms: number): unknown => {
		const id = this.nextId++;
		this.timers.set(id, {at: this.time + ms, callback});
		return id;
	};
	clearTimeout = (handle: unknown): void => {
		this.timers.delete(handle as number);
	};

	pendingDelays(): Array<number> {
		return [...this.timers.values()].map((timer) => timer.at - this.time).sort((a, b) => a - b);
	}

	async advance(ms: number): Promise<void> {
		const end = this.time + ms;
		for (;;) {
			const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at);
			if (due.length === 0) break;
			const [id, timer] = due[0];
			this.timers.delete(id);
			this.time = timer.at;
			timer.callback();
			await flush();
		}
		this.time = end;
		await flush();
	}
}

class FakeBackend implements UpdateBackend {
	checks: Array<BackendCheck | Error> = [];
	defaultCheck: BackendCheck = {kind: 'none'};
	staged: UpdateOffer | null = null;
	downloads: Array<{offer: UpdateOffer; run: Deferred<void>; progress: (percent: number) => void}> = [];
	applied: Array<UpdateOffer> = [];
	discarded = 0;
	checkCount = 0;

	async check(): Promise<BackendCheck> {
		this.checkCount += 1;
		const next = this.checks.shift() ?? this.defaultCheck;
		if (next instanceof Error) throw next;
		return next;
	}
	download(offer: UpdateOffer, onProgress: (percent: number) => void): Promise<void> {
		const run = deferred<void>();
		this.downloads.push({offer, run, progress: onProgress});
		return run.promise;
	}
	async restoreStaged(): Promise<UpdateOffer | null> {
		return this.staged;
	}
	discardStaged(): void {
		this.discarded += 1;
	}
	apply(offer: UpdateOffer): void {
		this.applied.push(offer);
	}
}

class FakePrompts {
	downloadAnswers: Array<boolean> = [];
	installAnswers: Array<boolean> = [];
	askedDownload: Array<string> = [];
	askedInstall: Array<string> = [];
	discardedNotices = 0;
	downloadPageOffers = 0;
	broughtForward = 0;
	progressLog: Array<number | null> = [];

	async askDownload(offer: UpdateOffer): Promise<boolean> {
		this.askedDownload.push(offer.version);
		return this.downloadAnswers.shift() ?? false;
	}
	async askInstall(offer: UpdateOffer): Promise<boolean> {
		this.askedInstall.push(offer.version);
		return this.installAnswers.shift() ?? false;
	}
	bringForward(): void {
		this.broughtForward += 1;
	}
	notifyDiscarded(): void {
		this.discardedNotices += 1;
	}
	offerDownloadPage(): void {
		this.downloadPageOffers += 1;
	}
	progress(percent: number | null): void {
		this.progressLog.push(percent);
	}
}

class FakeMemory {
	decline: PromptDecline | null = null;
	failures: FailureCount | null = null;
	getDecline = () => this.decline;
	setDecline = (value: PromptDecline | null) => {
		this.decline = value;
	};
	getFailures = () => this.failures;
	setFailures = (value: FailureCount | null) => {
		this.failures = value;
	};
}

function setup(
	options: {memory?: FakeMemory; clock?: FakeClock; backend?: FakeBackend; timing?: Partial<ShellUpdaterTiming>} = {},
) {
	const clock = options.clock ?? new FakeClock();
	const backend = options.backend ?? new FakeBackend();
	const prompts = new FakePrompts();
	const memory = options.memory ?? new FakeMemory();
	const published: Array<boolean> = [];
	let running: Promise<void> | null = null;
	const gate = {
		publish: (check: {shellNewer: boolean}) => {
			published.push(check.shellNewer);
		},
		start: () => {
			if (running != null) return false;
			running = updater.start().finally(() => {
				running = null;
			});
			return true;
		},
	};
	const logger = {info: () => {}, warn: () => {}, error: () => {}};
	const updater: ShellUpdater = new ShellUpdater({
		backend,
		prompts,
		memory,
		gate,
		clock,
		logger,
		timing: options.timing,
	});
	return {clock, backend, prompts, memory, updater, published, gate};
}

describe('resolveTestTiming', () => {
	it('honours the interval only on the test channel, at least 30 s', () => {
		expect(resolveTestTiming('stable', '60')).toEqual({});
		expect(resolveTestTiming('test', undefined)).toEqual({});
		expect(resolveTestTiming('test', 'abc')).toEqual({});
		expect(resolveTestTiming('test', '5')).toEqual({
			intervalMs: 30_000,
			snoozeMs: 30_000,
			rejectRetryMs: 30_000,
			backoffMs: [30_000, 30_000, 30_000, 30_000, 30_000],
		});
		expect(resolveTestTiming('test', '120')).toEqual({
			intervalMs: 120_000,
			snoozeMs: 120_000,
			rejectRetryMs: 60_000,
			backoffMs: [120_000, 120_000, 120_000, 120_000, 120_000],
		});
	});

	it('backs off at most one test interval on the test channel', async () => {
		const clock = new FakeClock();
		const backend = new FakeBackend();
		backend.checks = [new Error('offline')];
		const {updater} = setup({clock, backend, timing: resolveTestTiming('test', '30')});
		await updater.tick();
		expect(clock.pendingDelays()).toEqual([30_000]);
	});
});

describe('formatDownloadSize', () => {
	it('uses decimal MB in the user language', () => {
		expect(formatDownloadSize(9_800_000, true)).toBe('9,8 MB');
		expect(formatDownloadSize(9_800_000, false)).toBe('9.8 MB');
		expect(formatDownloadSize(351_000_000, true)).toBe('351 MB');
	});
});

describe('ShellUpdater', () => {
	it('asks, downloads in the background, asks again, then applies', async () => {
		const {backend, prompts, updater, published} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		prompts.downloadAnswers = [true];
		prompts.installAnswers = [true];
		await updater.tick();
		await flush();
		expect(prompts.askedDownload).toEqual([V1.version]);
		expect(updater.state).toBe('downloading');
		expect(backend.downloads).toHaveLength(1);
		backend.downloads[0].progress(50);
		backend.downloads[0].run.resolve();
		await flush();
		expect(prompts.askedInstall).toEqual([V1.version]);
		expect(backend.applied).toEqual([V1]);
		expect(updater.state).toBe('applying');
		expect(prompts.progressLog).toContain(50);
		expect(published).toContain(true);
	});

	it('never downloads or prompts from a plain check', async () => {
		const {backend, prompts, updater} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		expect(await updater.check(true)).toEqual({shellNewer: true, modulesChanged: false});
		await flush();
		expect(prompts.askedDownload).toEqual([]);
		expect(backend.downloads).toEqual([]);
	});

	it('treats no update as idle and asks nothing', async () => {
		const {backend, prompts, updater} = setup();
		await updater.tick();
		await flush();
		expect(updater.state).toBe('idle');
		expect(prompts.askedDownload).toEqual([]);
		expect(backend.checkCount).toBe(1);
	});

	it('declining prompt 1 downloads nothing and asks again only after 24 h', async () => {
		const {clock, backend, prompts, memory, updater} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		await updater.tick();
		await flush();
		expect(prompts.askedDownload).toHaveLength(1);
		expect(memory.decline?.prompt).toBe('download');
		expect(backend.downloads).toEqual([]);
		await clock.advance(20 * HOUR);
		expect(prompts.askedDownload).toHaveLength(1);
		await clock.advance(5 * HOUR);
		expect(prompts.askedDownload).toHaveLength(2);
		expect(backend.downloads).toEqual([]);
	});

	it('the tray or update icon asks right away during a snooze', async () => {
		const {backend, prompts, updater, gate} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		await updater.tick();
		await flush();
		expect(prompts.askedDownload).toHaveLength(1);
		prompts.downloadAnswers = [true];
		expect(gate.start()).toBe(true);
		await flush();
		expect(prompts.askedDownload).toHaveLength(2);
		expect(backend.downloads).toHaveLength(1);
	});

	it('declining prompt 2 applies nothing, and the next launch asks again after 24 h', async () => {
		const memory = new FakeMemory();
		const first = setup({memory});
		first.backend.defaultCheck = {kind: 'offer', offer: V1};
		first.prompts.downloadAnswers = [true];
		await first.updater.tick();
		await flush();
		first.backend.downloads[0].run.resolve();
		await flush();
		expect(first.prompts.askedInstall).toEqual([V1.version]);
		expect(first.backend.applied).toEqual([]);
		expect(memory.decline?.prompt).toBe('install');
		first.updater.stop();

		const clock = new FakeClock();
		clock.time = first.clock.time + 2 * HOUR;
		const backend = new FakeBackend();
		backend.staged = V1;
		backend.defaultCheck = {kind: 'offer', offer: V1};
		const second = setup({memory, clock, backend});
		await second.updater.init();
		expect(second.updater.state).toBe('ready');
		await second.updater.tick();
		await flush();
		expect(second.prompts.askedInstall).toEqual([]);
		expect(second.backend.downloads).toEqual([]);
		second.prompts.installAnswers = [true];
		await clock.advance(25 * HOUR);
		expect(second.prompts.askedInstall).toEqual([V1.version]);
		expect(second.backend.applied).toEqual([V1]);
	});

	it('marks a download with no progress for 120 s as failed and offers it again at the next tick', async () => {
		const {clock, backend, prompts, memory, updater} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		prompts.downloadAnswers = [true, true];
		await updater.tick();
		await flush();
		backend.downloads[0].progress(10);
		await clock.advance(119_000);
		expect(updater.state).toBe('downloading');
		await clock.advance(2_000);
		expect(updater.state).toBe('available');
		expect(memory.failures).toEqual({version: V1.version, count: 1});
		await clock.advance(DEFAULT_TIMING.intervalMs * 1.1);
		expect(prompts.askedDownload).toHaveLength(2);
		// The stalled attempt is still running, so the second "Baixar" joins it.
		expect(backend.downloads).toHaveLength(1);
		await clock.advance(121_000);
		expect(memory.failures).toEqual({version: V1.version, count: 2});
		await clock.advance(DEFAULT_TIMING.intervalMs * 1.1);
		expect(prompts.askedDownload).toHaveLength(2);
		expect(updater.state).toBe('idle');
	});

	it('a repeated percent keeps a slow download alive past the stall window', async () => {
		const {clock, backend, prompts, memory, updater} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		prompts.downloadAnswers = [true];
		await updater.tick();
		await flush();
		backend.downloads[0].progress(5);
		for (let i = 0; i < 10; i += 1) {
			await clock.advance(60_000);
			backend.downloads[0].progress(5);
		}
		expect(updater.state).toBe('downloading');
		expect(memory.failures).toBeNull();
		backend.downloads[0].run.resolve();
		await flush();
		expect(updater.state).toBe('ready');
	});

	it('a stalled download that finishes later still becomes ready', async () => {
		const {clock, backend, prompts, updater} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		prompts.downloadAnswers = [true];
		await updater.tick();
		await flush();
		await clock.advance(121_000);
		expect(updater.state).toBe('available');
		backend.downloads[0].run.resolve();
		await flush();
		expect(updater.state).toBe('ready');
		expect(prompts.askedInstall).toEqual([V1.version]);
	});

	it('discards a bad hash, tells the user, offers once more, then stops', async () => {
		const {clock, backend, prompts, updater} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		prompts.downloadAnswers = [true, true];
		await updater.tick();
		await flush();
		backend.downloads[0].run.reject(new UpdateHashMismatchError('sha256 differs'));
		await flush();
		expect(prompts.discardedNotices).toBe(1);
		expect(prompts.askedInstall).toEqual([]);
		expect(updater.state).toBe('available');
		await clock.advance(DEFAULT_TIMING.intervalMs * 1.1);
		expect(prompts.askedDownload).toHaveLength(2);
		backend.downloads[1].run.reject(new UpdateHashMismatchError('sha256 differs'));
		await flush();
		await clock.advance(DEFAULT_TIMING.intervalMs * 1.1);
		expect(prompts.askedDownload).toHaveLength(2);
		expect(backend.applied).toEqual([]);
	});

	it('offers the full package right away after a failed delta rebuild', async () => {
		const {backend, prompts, updater, gate} = setup();
		const full = {...V1, downloadBytes: 264_000_000};
		backend.defaultCheck = {kind: 'offer', offer: V1};
		prompts.downloadAnswers = [true];
		await updater.tick();
		await flush();
		backend.downloads[0].run.reject(new UpdateHashMismatchError('content digest differs', full));
		await flush();
		expect(updater.state).toBe('available');
		expect(updater.offer).toEqual(full);
		// The tray "Update now" before the next tick asks with the full size and downloads that offer.
		prompts.downloadAnswers = [true];
		expect(gate.start()).toBe(true);
		await flush();
		expect(backend.downloads[1].offer).toEqual(full);
	});

	it('drops a staged v1 when the feed shows v2', async () => {
		const backend = new FakeBackend();
		backend.staged = V1;
		backend.defaultCheck = {kind: 'offer', offer: V2};
		const {prompts, updater} = setup({backend});
		await updater.init();
		expect(updater.state).toBe('ready');
		await updater.tick();
		await flush();
		expect(backend.discarded).toBe(1);
		expect(updater.offer?.version).toBe(V2.version);
		expect(prompts.askedDownload).toEqual([V2.version]);
		expect(prompts.askedInstall).toEqual([]);
	});

	it('retries a feed that fails verification once after 60 s, then waits for the next tick', async () => {
		const {clock, backend, updater} = setup();
		backend.defaultCheck = {kind: 'rejected', detail: 'bad-signature'};
		await updater.tick();
		expect(clock.pendingDelays()).toEqual([60_000]);
		await clock.advance(60_000);
		expect(backend.checkCount).toBe(2);
		expect(clock.pendingDelays()).toEqual([DEFAULT_TIMING.intervalMs]);
		expect(updater.state).toBe('idle');
	});

	it('backs off 15, 30, 60 minutes on network errors, capped at 4 h', async () => {
		const {clock, backend, updater, prompts} = setup();
		backend.checks = [new Error('offline'), new Error('offline'), new Error('offline')];
		await updater.tick();
		expect(clock.pendingDelays()).toEqual([15 * 60_000]);
		await clock.advance(15 * 60_000);
		expect(clock.pendingDelays()).toEqual([30 * 60_000]);
		await clock.advance(30 * 60_000);
		expect(clock.pendingDelays()).toEqual([60 * 60_000]);
		expect(prompts.askedDownload).toEqual([]);
		await clock.advance(60 * 60_000);
		expect(clock.pendingDelays()).toEqual([DEFAULT_TIMING.intervalMs]);
	});

	// An offline start: the first tick fails and waits on the network backoff.
	async function offlineStart(options: Parameters<typeof setup>[0] = {}) {
		const env = setup(options);
		env.backend.checks = [new Error('offline')];
		await env.updater.tick();
		expect(env.clock.pendingDelays()).toEqual([DEFAULT_TIMING.backoffMs[0]]);
		return env;
	}

	it('runs one tick right away when a gate check works after an offline start, and that tick asks', async () => {
		const {clock, backend, updater, prompts} = await offlineStart();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		// The renderer's gate check after the network returns. It never prompts itself.
		expect(await updater.check(false)).toEqual({shellNewer: true, modulesChanged: false});
		await flush();
		expect(prompts.askedDownload).toEqual([]);
		expect(clock.pendingDelays()).toEqual([0]);
		await clock.advance(0);
		expect(backend.checkCount).toBe(3);
		expect(prompts.askedDownload).toEqual([V1.version]);
		expect(clock.pendingDelays()).toEqual([DEFAULT_TIMING.intervalMs]);
		expect(updater.failingNetwork).toBe(false);
	});

	it('retries a bad signature only once when the network comes back to it', async () => {
		const {clock, backend, updater} = await offlineStart();
		backend.defaultCheck = {kind: 'rejected', detail: 'bad-signature'};
		await updater.check(false);
		await clock.advance(0);
		expect(clock.pendingDelays()).toEqual([DEFAULT_TIMING.rejectRetryMs]);
		await clock.advance(DEFAULT_TIMING.rejectRetryMs);
		expect(clock.pendingDelays()).toEqual([DEFAULT_TIMING.intervalMs]);
		expect(backend.checkCount).toBe(4);
	});

	it('asks to install a staged update when the network comes back', async () => {
		const {clock, backend, updater, prompts} = await offlineStart();
		// The update staged by an earlier launch is restored after the failed tick.
		backend.staged = V1;
		await updater.init();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		await updater.check(false);
		await flush();
		expect(prompts.askedInstall).toEqual([]);
		await clock.advance(0);
		expect(updater.state).toBe('ready');
		expect(prompts.askedInstall).toEqual([V1.version]);
	});

	it('runs no tick and asks nothing when stopped during the recovering check', async () => {
		const {clock, backend, updater, prompts} = await offlineStart();
		const reply = deferred<BackendCheck>();
		backend.check = async () => reply.promise;
		const check = updater.check(false);
		updater.stop();
		reply.resolve({kind: 'offer', offer: V1});
		await check;
		await clock.advance(DEFAULT_TIMING.intervalMs * 2);
		expect(clock.pendingDelays()).toEqual([]);
		expect(prompts.askedDownload).toEqual([]);
	});

	it('needs no extra tick when the recovering check is a tick', async () => {
		const {clock, backend, prompts} = await offlineStart();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		await clock.advance(DEFAULT_TIMING.backoffMs[0]);
		expect(backend.checkCount).toBe(2);
		expect(prompts.askedDownload).toEqual([V1.version]);
		expect(clock.pendingDelays()).toEqual([DEFAULT_TIMING.intervalMs]);
	});

	it('never prompts from a gate check with no earlier network failure', async () => {
		const {clock, backend, updater, prompts} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		await updater.check(false);
		await flush();
		expect(clock.pendingDelays()).toEqual([]);
		expect(prompts.askedDownload).toEqual([]);
		expect(updater.state).toBe('available');
	});

	it('rethrows network errors only for manual checks', async () => {
		const {backend, updater} = setup();
		backend.checks = [new Error('offline')];
		await expect(updater.check(true)).rejects.toThrow('offline');
		backend.checks = [new Error('offline')];
		await expect(updater.check(false)).resolves.toEqual({shellNewer: false, modulesChanged: false});
	});

	it('sends the user to the download page when the update cannot be staged here', async () => {
		const {clock, backend, prompts, updater} = setup();
		backend.defaultCheck = {kind: 'offer', offer: V1};
		prompts.downloadAnswers = [true];
		await updater.tick();
		await flush();
		backend.downloads[0].run.reject(new ManualInstallRequiredError('EACCES'));
		await flush();
		expect(prompts.downloadPageOffers).toBe(1);
		await clock.advance(DEFAULT_TIMING.intervalMs * 1.1);
		expect(prompts.askedDownload).toHaveLength(1);
	});
});
