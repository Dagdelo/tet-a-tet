// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {SOUNDBOARD_POLICY_DEFAULTS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {generateSnowflake} from '@fluxer/snowflake/src/Snowflake';
import {afterEach, expect, it} from 'vitest';
import {getSoundboardPolicyRepository} from '../SoundboardPolicyRepository';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {rankTrending} from '../SoundboardTrending';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => resetSoundboardTestServices());
it('ranks by count, last play and numeric id', () => {
	expect(
		rankTrending([
			{soundId: '9', count: 1, lastMs: 2},
			{soundId: '10', count: 1, lastMs: 2},
			{soundId: '2', count: 2, lastMs: 0},
			{soundId: '1', count: 1, lastMs: 3},
		]).map((x) => x.soundId),
	).toEqual(['2', '1', '10', '9']);
});
it('uses hourly boundaries, filters cached results per viewer and removes deleted sounds', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			{...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 0},
			null,
			new Date(),
		);
		const y = (await (await uploadGuildSound(harness, ctx.owner.token, ctx.guild.id)).json()) as {id: string};
		const z = (await (await uploadGuildSound(harness, ctx.owner.token, ctx.guild.id)).json()) as {id: string};
		const hour = Math.floor(Date.now() / 3600000) * 3600000;
		deps.setNow(hour - 1);
		expect((await ctx.play(ctx.sender, 'c0', 'trending-play-000001', y.id)).status).toBe(200);
		deps.setNow(hour);
		expect((await ctx.play(ctx.sender, 'c0', 'trending-play-000002', z.id)).status).toBe(200);
		deps.setNow(hour + 1000);
		expect((await ctx.play(ctx.sender, 'c0', 'trending-play-000003', z.id)).status).toBe(200);
		deps.setNow(hour + 30000);
		expect(await (await ctx.picker()).json()).toMatchObject({
			play_counts: [
				{id: z.id, count: 2},
				{id: y.id, count: 1},
			],
			trending: [],
		});
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/guilds/${ctx.guild.id}/blocks/${y.id}`,
					method: 'PUT',
					headers: {authorization: ctx.owner.token},
				})
			).status,
		).toBe(204);
		expect(await (await ctx.picker(ctx.members[1])).json()).toMatchObject({
			play_counts: [{id: z.id, count: 2}],
			trending: [],
		});
		expect((await deps.kv.readTrending(`g:${ctx.guild.id}`, hour + 30000)).some((x) => x.soundId === y.id)).toBe(true);
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/guilds/${ctx.guild.id}/sounds/${z.id}`,
					method: 'DELETE',
					headers: {authorization: ctx.owner.token},
				})
			).status,
		).toBe(204);
		expect(await (await ctx.picker()).json()).toMatchObject({play_counts: [], trending: []});
		deps.setNow(hour + 166 * 3600000);
		expect(
			(await deps.kv.readTrending(`g:${ctx.guild.id}`, hour + 166 * 3600000)).some((x) => x.soundId === y.id),
		).toBe(true);
		deps.setNow(hour + 167 * 3600000);
		expect(
			(await deps.kv.readTrending(`g:${ctx.guild.id}`, hour + 167 * 3600000)).some((x) => x.soundId === y.id),
		).toBe(false);
	} finally {
		await harness.shutdown();
	}
});

it('records only eligible scopes, deduplicates and starts stats before dispatch settles', async () => {
	const {createFriendship, createGroupDmChannel} = await import('@app/api/channel/tests/ChannelTestUtils');
	const {vi} = await import('vitest');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			{...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 0},
			null,
			new Date(),
		);
		const sound = (await (await uploadGuildSound(harness, ctx.owner.token, ctx.guild.id)).json()) as {id: string};
		const now = Date.now();
		deps.setNow(now);
		let settled = false;
		let startedBeforeSettled = false;
		const original = deps.kv.recordTrendingPlay.bind(deps.kv);
		const stats = vi.spyOn(deps.kv, 'recordTrendingPlay').mockImplementation(async (...args) => {
			startedBeforeSettled = !settled;
			await original(...args);
		});
		vi.spyOn(ctx.gateway, 'dispatchPresence').mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 200));
			settled = true;
		});
		expect((await ctx.play(ctx.sender, 'c0', 'trending-concurrent-01', sound.id)).status).toBe(200);
		expect(startedBeforeSettled).toBe(true);
		expect(await (await ctx.picker()).json()).toMatchObject({play_counts: [{id: sound.id}], trending: []});
		expect(await (await ctx.play(ctx.sender, 'c0', 'trending-concurrent-01', sound.id)).json()).toMatchObject({
			duplicate: true,
		});
		expect(stats).toHaveBeenCalledTimes(1);
		expect((await ctx.play(ctx.sender, 'c0', 'personal-in-guild-001')).status).toBe(200);
		expect(stats).toHaveBeenCalledTimes(2);
		await createFriendship(harness, ctx.sender, ctx.members[1]);
		const dm = await createGroupDmChannel(harness, ctx.sender.token, [ctx.members[1].userId]);
		ctx.gateway.rosters.set(dm.id, [{userId: ctx.sender.userId, connectionId: 'dm', channelId: dm.id}]);
		await createFriendship(harness, ctx.sender, ctx.members[2]);
		const group = await createGroupDmChannel(harness, ctx.sender.token, [ctx.members[1].userId, ctx.members[2].userId]);
		ctx.gateway.rosters.set(group.id, [{userId: ctx.sender.userId, connectionId: 'dm', channelId: group.id}]);
		for (const [index, playId] of ['personal-in-dm-00001', 'personal-in-dm-00002'].entries()) {
			expect(
				(
					await harness.requestJson({
						path: `/tetatet/soundboard/channels/${index === 0 ? dm.id : group.id}/plays`,
						method: 'POST',
						headers: {authorization: ctx.sender.token},
						body: {sound_id: ctx.sound.id, connection_id: 'dm', play_id: playId},
					})
				).status,
			).toBe(200);
		}
		expect(await deps.kv.readTrending(`dm:${ctx.sender.userId}`, now)).toMatchObject([
			{soundId: ctx.sound.id, count: 2},
		]);
		const repo = new SoundboardRepository();
		const otherId = generateSnowflake();
		await repo.insertSound({
			...(await repo.getSound(BigInt(ctx.sound.id)))!,
			sound_id: otherId,
			owner_id: BigInt(ctx.members[1].userId),
		});
		await deps.kv.recordTrendingPlay(`dm:${ctx.sender.userId}`, String(otherId), now + 61000);
		deps.setNow(now + 61000);
		expect(
			await (
				await harness.requestJson({
					path: `/tetatet/soundboard/channels/${dm.id}/picker`,
					headers: {authorization: ctx.sender.token},
				})
			).json(),
		).toMatchObject({play_counts: [{id: ctx.sound.id}], trending: []});
		expect(
			await (
				await harness.requestJson({
					path: `/tetatet/soundboard/channels/${dm.id}/picker`,
					headers: {authorization: ctx.members[1].token},
				})
			).json(),
		).toMatchObject({play_counts: [], trending: []});
	} finally {
		await harness.shutdown();
	}
});

it('returns counts for all playable sounds', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			{...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 0},
			null,
			new Date(),
		);
		const sounds: Array<{id: string}> = [];
		for (let i = 0; i < 12; i++)
			sounds.push((await (await uploadGuildSound(harness, ctx.owner.token, ctx.guild.id)).json()) as {id: string});
		let now = Date.now();
		for (const [i, sound] of sounds.entries()) {
			if (i === 9) now += 61000;
			deps.setNow(now + i);
			expect((await ctx.play(ctx.sender, 'c0', `trending-limit-${String(i).padStart(8, '0')}`, sound.id)).status).toBe(
				200,
			);
		}
		const picker = (await (await ctx.picker()).json()) as {play_counts: Array<{id: string}>};
		expect(picker.play_counts).toHaveLength(12);
		expect(picker.play_counts.map((row) => row.id)).toEqual(sounds.reverse().map((row) => row.id));
	} finally {
		await harness.shutdown();
	}
});
