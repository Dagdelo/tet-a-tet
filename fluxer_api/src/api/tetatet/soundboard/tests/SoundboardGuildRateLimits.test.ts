// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {upsertOne} from '@app/api/database/CassandraQueryExecution';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {SOUNDBOARD_POLICY_DEFAULTS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {afterEach, expect, it, vi} from 'vitest';
import {getSoundboardPolicyRepository} from '../SoundboardPolicyRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {TetatetSoundboardPolicy} from '../SoundboardTables';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

afterEach(() => {
	resetSoundboardTestServices();
	vi.restoreAllMocks();
});

it('shares the member window across DM and guild calls while DM ignores guild policy', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await createFriendship(harness, ctx.sender, ctx.members[1]);
		const dm = await createGroupDmChannel(harness, ctx.sender.token, [ctx.members[1].userId]);
		ctx.gateway.rosters.set(dm.id, [{userId: ctx.sender.userId, connectionId: 'dm', channelId: dm.id}]);
		const dmPlay = (i: number) =>
			harness.requestJson({
				method: 'POST',
				path: `/tetatet/soundboard/channels/${dm.id}/plays`,
				headers: {authorization: ctx.sender.token},
				body: {sound_id: ctx.sound.id, connection_id: 'dm', play_id: `dm-cross-${String(i).padStart(12, '0')}`},
			});
		const policy = getSoundboardPolicyRepository();
		const guild = createGuildID(BigInt(ctx.guild.id));
		await policy.upsertPolicy(
			guild,
			{...SOUNDBOARD_POLICY_DEFAULTS, allow_personal: false, channel_limit_per_min: 1},
			null,
			new Date(),
		);
		for (let i = 0; i < 5; i++) expect((await dmPlay(i)).status).toBe(200);
		await policy.upsertPolicy(guild, {...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 0}, null, new Date());
		for (let i = 0; i < 5; i++)
			expect((await ctx.play(ctx.sender, 'c0', `guild-cross-${String(i).padStart(12, '0')}`)).status).toBe(200);
		expect((await dmPlay(5)).status).toBe(429);
	} finally {
		await harness.shutdown();
	}
});

it('returns the longer retry when cooldown and channel both fail', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			{...SOUNDBOARD_POLICY_DEFAULTS, channel_limit_per_min: 1, cooldown_s: 3},
			null,
			new Date(),
		);
		const start = Date.now();
		deps.setNow(start);
		expect((await ctx.play()).status).toBe(200);
		deps.setNow(start + 1000);
		const response = await ctx.play(ctx.sender, 'c0', 'both-limits-000000001');
		expect(response.status).toBe(429);
		expect(await response.json()).toMatchObject({retry_after: 59});
	} finally {
		await harness.shutdown();
	}
});

it('enforces cooldown per sender and permits ten plays with cooldown disabled', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const second = ctx.members[1];
		const upload = await harness.requestJson({
			method: 'POST',
			path: '/tetatet/soundboard/@me/sounds',
			headers: {authorization: second.token},
			body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
		});
		expect(upload.status).toBe(201);
		const sound = (await upload.json()) as {id: string};
		expect((await ctx.play()).status).toBe(200);
		expect((await ctx.play(second, 'c1', 'second-sender-000001', sound.id)).status).toBe(200);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			{...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 0},
			null,
			new Date(),
		);
		for (let i = 1; i < 10; i++)
			expect((await ctx.play(ctx.sender, 'c0', `no-cooldown-${String(i).padStart(12, '0')}`)).status).toBe(200);
		expect((await ctx.play(ctx.sender, 'c0', 'member-limit-0000001')).status).toBe(429);
	} finally {
		await harness.shutdown();
	}
});

it.each([5, 30, 45])('enforces stored channel limit %i under concurrent senders', async (storedLimit) => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const limit = Math.min(storedLimit, 30);
		await upsertOne(
			TetatetSoundboardPolicy.upsertAll({
				guild_id: createGuildID(BigInt(ctx.guild.id)),
				...SOUNDBOARD_POLICY_DEFAULTS,
				channel_limit_per_min: storedLimit,
				cooldown_s: 0,
				updated_by: null,
				updated_at: new Date(),
			}),
		);
		const sounds = [ctx.sound.id];
		for (const account of ctx.members.slice(1, 5)) {
			const upload = await harness.requestJson({
				method: 'POST',
				path: '/tetatet/soundboard/@me/sounds',
				headers: {authorization: account.token},
				body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
			});
			expect(upload.status).toBe(201);
			sounds.push(((await upload.json()) as {id: string}).id);
		}
		const count = limit === 5 ? 2 : 7;
		const requests = ctx.members
			.slice(0, 5)
			.flatMap((account, i) =>
				Array.from({length: count}, (_, n) => ({account, i, id: `parallel-${i}-${String(n).padStart(12, '0')}`})),
			);
		const results = await Promise.all(requests.map(({account, i, id}) => ctx.play(account, `c${i}`, id, sounds[i])));
		expect(results.filter((response) => response.status === 200)).toHaveLength(limit);
		const rejected = results
			.map((response, i) => ({response, request: requests[i]}))
			.filter(({response}) => response.status === 429);
		expect(rejected).toHaveLength(requests.length - limit);
		const state = deps.kv as unknown as {
			windows: Map<string, {entries: Map<string, number>}>;
			cooldowns: Map<string, unknown>;
		};
		for (const {response, request} of rejected) {
			expect(((await response.json()) as {retry_after: number}).retry_after).toBeGreaterThanOrEqual(1);
			expect(state.windows.get(`m:${request.account.userId}`)?.entries.has(request.id) ?? false).toBe(false);
			expect(state.cooldowns.has(`${ctx.channel.id}:${request.account.userId}`)).toBe(false);
		}
	} finally {
		await harness.shutdown();
	}
});
it('applies cooldown, rolls back rejection and releases entries after storage failure', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const base = Date.now();
		deps.setNow(base);
		expect((await ctx.play()).status).toBe(200);
		deps.setNow(base + 1000);
		const limited = await ctx.play(ctx.sender, 'c0', 'limited-play-0000001');
		expect(limited.status).toBe(429);
		expect(await limited.json()).toMatchObject({retry_after: 2});
		deps.setNow(base + 3000);
		const spy = vi.spyOn(deps.kv, 'storeAcceptedPlay').mockRejectedValueOnce(new Error('injected'));
		const id = 'storage-fail-0000001';
		expect((await ctx.play(ctx.sender, 'c0', id)).status).toBe(503);
		const state = deps.kv as unknown as {
			windows: Map<string, {entries: Map<string, number>}>;
			cooldowns: Map<string, {entry: string}>;
		};
		expect(state.windows.get(`m:${ctx.sender.userId}`)?.entries.has(id) ?? false).toBe(false);
		expect(state.windows.get(`c:${ctx.channel.id}`)?.entries.has(`${ctx.sender.userId}:${id}`) ?? false).toBe(false);
		expect([...state.cooldowns.values()].some((value) => value.entry === `${ctx.sender.userId}:${id}`)).toBe(false);
		spy.mockRestore();
		expect((await ctx.play(ctx.sender, 'c0', id)).status).toBe(200);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			{...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 0},
			null,
			new Date(),
		);
		expect((await ctx.play(ctx.sender, 'c0', 'no-cooldown-00000001')).status).toBe(200);
	} finally {
		await harness.shutdown();
	}
});
