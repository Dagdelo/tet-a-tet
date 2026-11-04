// SPDX-License-Identifier: AGPL-3.0-or-later
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {blockUser, createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {createChannel, createGuild} from '@app/api/guild/tests/GuildTestUtils';
import type {GatewayVoiceStateEntry} from '@app/api/infrastructure/IGatewayService';
import {setInjectedGatewayService} from '@app/api/middleware/ServiceRegistry';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {NoopGatewayService} from '@app/api/test/NoopGatewayService';
import {SoundboardSoundPlayEvent} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {checkSoundboardIpLimit, soundboardIpKey} from '../SoundboardIpLimits';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

class CallGateway extends NoopGatewayService {
	roster: Array<GatewayVoiceStateEntry> = [];
	events: Array<{userId: string; data: unknown}> = [];
	hanging = new Set<string>();
	override async getVoiceStatesForChannel() {
		return {voiceStates: this.roster};
	}
	override async dispatchPresence(params: Parameters<NoopGatewayService['dispatchPresence']>[0]) {
		if (params.event !== 'SOUNDBOARD_SOUND_PLAY') return;
		this.events.push({userId: String(params.userId), data: params.data});
		if (this.hanging.has(String(params.userId))) await new Promise(() => {});
	}
}
afterEach(() => {
	resetSoundboardTestServices();
	vi.restoreAllMocks();
});
describe('DM play', () => {
	it('delivers per listener, deduplicates, applies eligibility and rolls back failures', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const [a, b, c, d] = await Promise.all(Array.from({length: 4}, () => createTestAccount(harness)));
			for (const account of [b, c, d]) await createFriendship(harness, a, account);
			const dm = await createGroupDmChannel(harness, a.token, [b.userId, c.userId, d.userId]);
			const gateway = new CallGateway();
			gateway.roster = [a, b, c, d].map((account, i) => ({
				userId: account.userId,
				connectionId: `${'abcd'[i]}-1`,
				channelId: dm.id,
				selfDeaf: i === 2,
			}));
			setInjectedGatewayService(gateway);
			const upload = await harness.requestJson({
				method: 'POST',
				path: '/tetatet/soundboard/@me/sounds',
				headers: {authorization: a.token},
				body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
			});
			expect(upload.status).toBe(201);
			const sound = (await upload.json()) as {id: string};
			const path = `/tetatet/soundboard/channels/${dm.id}/plays`;
			const request = (id: string, connection = 'a-1', soundId = sound.id) =>
				harness.requestJson({
					method: 'POST',
					path,
					headers: {authorization: a.token},
					body: {sound_id: soundId, connection_id: connection, play_id: id},
				});
			const log = vi.spyOn(sharedTestLogger, 'info') as unknown as {mock: {calls: Array<Array<unknown>>}};
			const first = await request('play-00000000000001');
			expect(first.status).toBe(200);
			const response = (await first.json()) as {url: string};
			expect(gateway.events.map((e) => e.userId).sort()).toEqual([a.userId, b.userId, d.userId].sort());
			for (const event of gateway.events) {
				const payload = SoundboardSoundPlayEvent.parse(event.data);
				expect(
					verifySoundboardUrl(payload.url.replace(Config.endpoints.media, 'https://example.com'), {
						secret: Config.mediaProxy.secretKey,
						nowSeconds: Math.floor(Date.now() / 1000),
					})?.userId,
				).toBe(event.userId);
				for (const other of [a, b, c, d].filter((account) => account.userId !== event.userId)) {
					const forged = new URL(payload.url.replace(Config.endpoints.media, 'https://example.com'));
					forged.searchParams.set('u', other.userId);
					expect(
						verifySoundboardUrl(forged.toString(), {
							secret: Config.mediaProxy.secretKey,
							nowSeconds: Math.floor(Date.now() / 1000),
						}),
					).toBeNull();
				}
			}
			expect(
				log.mock.calls.some(
					(call) => call[1] === 'soundboard play dispatched' && 'dispatch_start_ms' in (call[0] as object),
				),
			).toBe(true);
			const dispatchLog = log.mock.calls.find((call) => call[1] === 'soundboard play dispatched')?.[0] as {
				settle_ms: Record<string, number>;
			};
			expect(Object.keys(dispatchLog.settle_ms).sort()).toEqual([a.userId, b.userId, d.userId].sort());
			const retry = await request('play-00000000000001');
			expect(await retry.json()).toMatchObject({duplicate: true, url: response.url});
			expect(gateway.events).toHaveLength(3);
			expect((await request('play-00000000000002', 'a-2')).status).toBe(403);
			gateway.roster[0].selfDeaf = true;
			expect(await (await request('play-00000000000003')).json()).toMatchObject({code: 'SOUNDBOARD_DEAFENED'});
			gateway.roster[0].selfDeaf = false;
			for (const method of ['writeReceipts', 'storeAcceptedPlay', 'checkMemberWindow', 'checkChannelWindow'] as const) {
				const original = deps.kv[method];
				const spy = vi.spyOn(deps.kv, method);
				spy.mockImplementationOnce((async (...args: Array<unknown>) => {
					await (original as (...values: Array<unknown>) => Promise<unknown>).apply(deps.kv, args);
					throw new Error('injected');
				}) as typeof original);
				const id = `rollback-${method}-000000`;
				const eventCount = gateway.events.length;
				const failed = await request(id);
				expect(failed.status).toBe(503);
				expect(gateway.events).toHaveLength(eventCount);
				const state = deps.kv as unknown as {windows: Map<string, {entries: Map<string, number>}>};
				expect(state.windows.get(`m:${a.userId}`)?.entries.has(id) ?? false).toBe(false);
				expect(state.windows.get(`c:${dm.id}`)?.entries.has(`${a.userId}:${id}`) ?? false).toBe(false);
				expect((await request(id)).status).toBe(200);
				spy.mockRestore();
			}
			const otherUpload = await harness.requestJson({
				method: 'POST',
				path: '/tetatet/soundboard/@me/sounds',
				headers: {authorization: b.token},
				body: {name: 'other', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
			});
			const otherSound = (await otherUpload.json()) as {id: string};
			expect(await (await request('other-sound-00000001', 'a-1', otherSound.id)).json()).toMatchObject({
				code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE',
			});
			const guild = await createGuild(harness, a.token, 'Test');
			const guildChannel = await createChannel(harness, a.token, guild.id, 'test');
			const guildPlay = await harness.requestJson({
				method: 'POST',
				path: `/tetatet/soundboard/channels/${guildChannel.id}/plays`,
				headers: {authorization: a.token},
				body: {sound_id: sound.id, connection_id: 'a-1', play_id: 'guild-play-000000001'},
			});
			expect(await guildPlay.json()).toMatchObject({code: 'SOUNDBOARD_CHANNEL_NOT_SUPPORTED'});

			gateway.hanging.add(b.userId);
			const start = Date.now();
			expect((await request('play-hanging-00000001')).status).toBe(200);
			expect(Date.now() - start).toBeLessThan(300);
			gateway.hanging.clear();
			const internals = deps.kv as unknown as {
				windows: Map<string, {entries: Map<string, number>}>;
				receipts: Map<string, number>;
			};
			for (const account of [a, b, d]) expect(internals.receipts.has(`${account.userId}:${sound.id}`)).toBe(true);
			const base = Date.now() + 120000;
			deps.setNow(base);
			for (let i = 0; i < 10; i++) expect((await request(`limit-${String(i).padStart(16, '0')}`)).status).toBe(200);
			deps.setNow(base + 59000);
			const limited = await request('limit-rejected-000001');
			expect(limited.status).toBe(429);
			expect(limited.headers.get('x-ratelimit-limit')).toBe('10');
			expect(limited.headers.get('x-ratelimit-reset-after')).toBe('1');
			expect(await limited.json()).toMatchObject({retry_after: 1});
			expect(internals.windows.get(`m:${a.userId}`)?.entries.has('limit-rejected-000001')).toBe(false);
			deps.setNow(base + 60000);
			expect((await request('limit-after-00000001')).status).toBe(200);
			deps.setNow(base + 180000);
			for (let i = 0; i < 10; i++) {
				deps.setNow(base + 180000 + i * 1000);
				expect((await request(`spread-${String(i).padStart(16, '0')}`)).status).toBe(200);
			}
			deps.setNow(base + 190000);
			expect(await (await request('spread-rejected-00001')).json()).toMatchObject({retry_after: 50});
			deps.setNow(base + 300000);
			for (let i = 0; i < 30; i++) await deps.kv.checkChannelWindow(dm.id, `other:${i}`, base + 300000, 30);
			const channelRejected = 'channel-rejected-001';
			expect((await request(channelRejected)).status).toBe(429);
			expect(internals.windows.get(`m:${a.userId}`)?.entries.has(channelRejected)).toBe(false);
			deps.setNow(base + 360000);

			const sharedId = 'shared-play-00000001';
			const bPlay = () =>
				harness.requestJson({
					method: 'POST',
					path,
					headers: {authorization: b.token},
					body: {sound_id: otherSound.id, connection_id: 'b-1', play_id: sharedId},
				});
			expect((await bPlay()).status).toBe(200);
			const failedStore = vi.spyOn(deps.kv, 'storeAcceptedPlay').mockRejectedValueOnce(new Error('injected'));
			expect((await request(sharedId)).status).toBe(503);
			const channelEntries = internals.windows.get(`c:${dm.id}`)?.entries;
			expect(channelEntries?.has(`${b.userId}:${sharedId}`)).toBe(true);
			expect(channelEntries?.has(`${a.userId}:${sharedId}`)).toBe(false);
			failedStore.mockRestore();
			expect((await request(sharedId)).status).toBe(200);
			expect(channelEntries?.has(`${a.userId}:${sharedId}`)).toBe(true);
			const previousLimits = Config.dev.disableRateLimits;
			try {
				Config.dev.disableRateLimits = false;
				for (let i = 0; i < 119; i++) await checkSoundboardIpLimit('mint', soundboardIpKey('127.0.0.1'));
				expect((await request('ip-limit-play-000001')).status).toBe(200);
				const second = await harness.requestJson({
					method: 'POST',
					path,
					headers: {authorization: b.token},
					body: {sound_id: otherSound.id, connection_id: 'b-1', play_id: 'ip-limit-play-000002'},
				});
				expect(second.status).toBe(429);
			} finally {
				Config.dev.disableRateLimits = previousLimits;
			}

			await blockUser(harness, b, a.userId);
			await blockUser(harness, a, d.userId);
			gateway.events = [];
			expect((await request('play-00000000000004')).status).toBe(200);
			expect(gateway.events.map((e) => e.userId).sort()).toEqual([a.userId, d.userId].sort());
			const slowBase = base + 420000;
			deps.setNow(slowBase);
			const slowWindow = vi.spyOn(deps.kv, 'checkChannelWindow');
			const originalWindow = deps.kv.checkChannelWindow.bind(deps.kv);
			slowWindow.mockImplementationOnce(async (...args: Parameters<typeof deps.kv.checkChannelWindow>) => {
				const result = await originalWindow(...args);
				deps.setNow(slowBase + 3000);
				return result;
			});
			gateway.events = [];
			const slow = await request('slow-window-00000001');
			expect(slow.status).toBe(200);
			expect(await slow.json()).toMatchObject({issued_at: slowBase + 3000});
			expect(gateway.events.length).toBeGreaterThan(0);
			for (const event of gateway.events) expect((event.data as {issued_at: number}).issued_at).toBe(slowBase + 3000);
			slowWindow.mockRestore();
			await deps.resetFlag();
			expect(await (await request('play-00000000000005')).json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
		} finally {
			await harness.shutdown();
		}
	});
});
