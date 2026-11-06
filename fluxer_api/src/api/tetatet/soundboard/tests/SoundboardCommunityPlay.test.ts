// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {acceptInvite, createChannelInvite, setupTestGuildWithMembers} from '@app/api/guild/tests/GuildTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, expect, it} from 'vitest';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => resetSoundboardTestServices());
it('plays community sounds, isolates defaults and applies policy changes', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const start = Date.now();
		deps.setNow(start);
		ctx.gateway.rosters.set(
			ctx.channel.id,
			[ctx.sender, ctx.members[1], ctx.outsider].map((account, i) => ({
				userId: account.userId,
				connectionId: `c${i}`,
				channelId: ctx.channel.id,
			})),
		);
		const upload = async (guildId: string, token: string) => {
			const response = await uploadGuildSound(harness, token, guildId);
			expect(response.status).toBe(201);
			return (await response.json()) as {id: string};
		};
		const s1 = await upload(ctx.guild.id, ctx.owner.token);
		const s2 = await upload(ctx.guild.id, ctx.owner.token);
		const soundPath = `/tetatet/soundboard/guilds/${ctx.guild.id}/sounds/${s2.id}`;
		const changeSound = (method: 'PATCH' | 'DELETE', body?: object) =>
			harness.requestJson({
				path: soundPath,
				method,
				headers: {authorization: ctx.owner.token},
				...(body ? {body} : {}),
			});
		const policy = (body: object) =>
			harness.requestJson({
				path: `/tetatet/soundboard/guilds/${ctx.guild.id}/policy`,
				method: 'PATCH',
				headers: {authorization: ctx.owner.token},
				body,
			});
		const validFor = (url: string, userId: string) =>
			expect(
				verifySoundboardUrl(url.replace(Config.endpoints.media, 'https://example.com'), {
					secret: Config.mediaProxy.secretKey,
					nowSeconds: Math.floor(start / 1000),
				})?.userId,
			).toBe(userId);
		expect((await changeSound('PATCH', {is_default: true})).status).toBe(200);
		const picker = (await (await ctx.picker()).json()) as {
			community: Array<{id: string; url: string}>;
			personal: Array<{id: string}>;
			favorites: Array<unknown>;
		};
		expect(picker.community.map((x) => x.id)).toEqual([s1.id, s2.id]);
		validFor(picker.community[1].url, ctx.sender.userId);
		const forged = new URL(picker.community[1].url.replace(Config.endpoints.media, 'https://example.com'));
		forged.searchParams.set('u', ctx.members[1].userId);
		expect(
			verifySoundboardUrl(forged.toString(), {
				secret: Config.mediaProxy.secretKey,
				nowSeconds: Math.floor(start / 1000),
			}),
		).toBeNull();
		expect(picker.personal.map((x) => x.id)).toEqual([ctx.sound.id]);
		expect(picker.favorites).toEqual([]);
		expect((await policy({cooldown_s: 0})).status).toBe(200);
		expect((await ctx.play(ctx.sender, 'c0', 'community-play-00001', s2.id)).status).toBe(200);
		expect(ctx.gateway.events.map((e) => e.userId).sort()).toEqual(
			[ctx.sender.userId, ctx.members[1].userId, ctx.outsider.userId].sort(),
		);
		for (const event of ctx.gateway.events) {
			const data = event.data as {sound: {owner_kind: string; owner_id: string}; url: string};
			expect(data.sound).toMatchObject({owner_kind: 'guild', owner_id: ctx.guild.id});
			validFor(data.url, event.userId);
			const url = new URL(data.url.replace(Config.endpoints.media, 'https://example.com'));
			url.searchParams.set('u', event.userId === ctx.sender.userId ? ctx.members[1].userId : ctx.sender.userId);
			expect(
				verifySoundboardUrl(url.toString(), {
					secret: Config.mediaProxy.secretKey,
					nowSeconds: Math.floor(start / 1000),
				}),
			).toBeNull();
		}
		expect((await ctx.play(ctx.sender, 'c0', 'community-play-00002', s1.id)).status).toBe(200);
		expect((await policy({allow_personal: false})).status).toBe(200);
		expect((await ctx.play(ctx.sender, 'c0', 'community-play-00003', s2.id)).status).toBe(200);
		const reject = async (request: () => Promise<Response>, code: string, id: string, channelId = ctx.channel.id) => {
			const count = ctx.gateway.events.length;
			const response = await request();
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({code});
			expect(ctx.gateway.events).toHaveLength(count);
			const state = deps.kv as unknown as {windows: Map<string, {entries: Map<string, number>}>};
			expect(state.windows.get(`m:${ctx.sender.userId}`)?.entries.has(id) ?? false).toBe(false);
			expect(state.windows.get(`c:${channelId}`)?.entries.has(`${ctx.sender.userId}:${id}`) ?? false).toBe(false);
		};
		await reject(
			() => ctx.play(ctx.sender, 'c0', 'personal-denied-0001'),
			'SOUNDBOARD_PERSONAL_DISABLED',
			'personal-denied-0001',
		);
		const other = await setupTestGuildWithMembers(harness, 1);
		const invite = await createChannelInvite(harness, other.owner.token, other.channels[0].id);
		await acceptInvite(harness, ctx.sender.token, invite.code);
		const foreign = await upload(other.guild.id, other.owner.token);
		await reject(
			() => ctx.play(ctx.sender, 'c0', 'foreign-denied-00001', foreign.id),
			'SOUNDBOARD_SOUND_NOT_PLAYABLE',
			'foreign-denied-00001',
		);
		await createFriendship(harness, ctx.sender, ctx.members[1]);
		const dm = await createGroupDmChannel(harness, ctx.sender.token, [ctx.members[1].userId]);
		ctx.gateway.rosters.set(dm.id, [{userId: ctx.sender.userId, connectionId: 'dm', channelId: dm.id}]);
		const dmPicker = await harness.requestJson({
			path: `/tetatet/soundboard/channels/${dm.id}/picker`,
			headers: {authorization: ctx.sender.token},
		});
		expect(await dmPicker.json()).toMatchObject({defaults: []});
		const dmPlay = () =>
			harness.requestJson({
				path: `/tetatet/soundboard/channels/${dm.id}/plays`,
				method: 'POST',
				headers: {authorization: ctx.sender.token},
				body: {sound_id: foreign.id, connection_id: 'dm', play_id: 'foreign-dm-00000001'},
			});
		await reject(dmPlay, 'SOUNDBOARD_SOUND_NOT_PLAYABLE', 'foreign-dm-00000001', dm.id);
		expect((await changeSound('PATCH', {is_default: false})).status).toBe(200);
		expect(await (await ctx.picker()).json()).toMatchObject({defaults: []});
		expect((await ctx.play(ctx.sender, 'c0', 'unflagged-play-00001', s2.id)).status).toBe(200);
		expect((await changeSound('DELETE')).status).toBe(204);
		expect(await (await ctx.picker()).json()).toMatchObject({defaults: []});
		await reject(
			() => ctx.play(ctx.sender, 'c0', 'deleted-play-0000001', s2.id),
			'SOUNDBOARD_SOUND_NOT_PLAYABLE',
			'deleted-play-0000001',
		);
		deps.setNow(start + 61000);
		expect((await policy({cooldown_s: 10, channel_limit_per_min: 2})).status).toBe(200);
		expect((await ctx.play(ctx.sender, 'c0', 'cooldown-first-00001', s1.id)).status).toBe(200);
		const eventsBeforeCooldown = ctx.gateway.events.length;
		const limited = await ctx.play(ctx.sender, 'c0', 'cooldown-denied-0001', s1.id);
		expect(limited.status).toBe(429);
		expect(await limited.json()).toMatchObject({retry_after: 10});
		expect(ctx.gateway.events).toHaveLength(eventsBeforeCooldown);
		const state = deps.kv as unknown as {windows: Map<string, {entries: Map<string, number>}>};
		expect(state.windows.get(`m:${ctx.sender.userId}`)?.entries.has('cooldown-denied-0001') ?? false).toBe(false);
		expect(
			state.windows.get(`c:${ctx.channel.id}`)?.entries.has(`${ctx.sender.userId}:cooldown-denied-0001`) ?? false,
		).toBe(false);
		deps.setNow(start + 71000);
		expect((await ctx.play(ctx.sender, 'c0', 'cooldown-after-00001', s1.id)).status).toBe(200);
		const eventsBeforeLimit = ctx.gateway.events.length;
		expect((await ctx.play(ctx.members[1], 'c1', 'channel-denied-00001', s1.id)).status).toBe(429);
		expect(ctx.gateway.events).toHaveLength(eventsBeforeLimit);
		expect(state.windows.get(`m:${ctx.members[1].userId}`)?.entries.has('channel-denied-00001') ?? false).toBe(false);
		expect(
			state.windows.get(`c:${ctx.channel.id}`)?.entries.has(`${ctx.members[1].userId}:channel-denied-00001`) ?? false,
		).toBe(false);
	} finally {
		await harness.shutdown();
	}
});
