// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {acceptInvite, createChannel, createChannelInvite, leaveGuild} from '@app/api/guild/tests/GuildTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, expect, it} from 'vitest';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => resetSoundboardTestServices());
it('plays favorites in calls, applies policy and blocks, and hides them after membership loss', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const a = await setupSoundboardGuild(harness);
		const invite = await createChannelInvite(harness, a.owner.token, a.guild.system_channel_id!);
		await acceptInvite(harness, b.sender.token, invite.code);
		await acceptInvite(harness, b.members[2].token, invite.code);
		const sound = (await (await uploadGuildSound(harness, a.owner.token, a.guild.id)).json()) as {id: string};
		const req = (path: string, method: string, token: string, body?: object) =>
			harness.requestJson({path, method, headers: {authorization: token}, ...(body ? {body} : {})});
		const fav = `/tetatet/soundboard/@me/favorites/${sound.id}`;
		const block = `/tetatet/soundboard/guilds/${b.guild.id}/blocks/${sound.id}`;
		const policy = `/tetatet/soundboard/guilds/${b.guild.id}/policy`;
		expect((await req(policy, 'PATCH', b.owner.token, {cooldown_s: 0})).status).toBe(200);
		expect((await req(fav, 'PUT', b.sender.token)).status).toBe(200);
		await createFriendship(harness, b.sender, b.members[1]);
		await createFriendship(harness, b.sender, b.members[2]);
		const group = await createGroupDmChannel(harness, b.sender.token, [b.members[1].userId, b.members[2].userId]);
		b.gateway.rosters.set(
			group.id,
			[b.sender, b.members[1], b.members[2]].map((u, i) => ({
				userId: u.userId,
				connectionId: `group${i}`,
				channelId: group.id,
			})),
		);
		const aChannel = await createChannel(harness, a.owner.token, a.guild.id, 'voice', 2);
		b.gateway.rosters.set(aChannel.id, [{userId: b.sender.userId, connectionId: 'a0', channelId: aChannel.id}]);
		const dm = await createGroupDmChannel(harness, b.sender.token, [b.members[1].userId]);
		b.gateway.rosters.set(
			dm.id,
			[b.sender, b.members[1]].map((u, i) => ({userId: u.userId, connectionId: `dm${i}`, channelId: dm.id})),
		);
		let sequence = 0;
		let now = Date.now();
		const play = async (
			channelId: string,
			connection: string,
			token = b.sender.token,
			playId = `favorite-play-${String(++sequence).padStart(8, '0')}`,
		) => {
			deps.setNow((now += 61000));
			return req(`/tetatet/soundboard/channels/${channelId}/plays`, 'POST', token, {
				sound_id: sound.id,
				connection_id: connection,
				play_id: playId,
			});
		};
		expect((await play(dm.id, 'dm0')).status).toBe(200);
		expect(await deps.kv.readTrending(`dm:${b.sender.userId}`, now)).toMatchObject([{soundId: sound.id, count: 1}]);
		expect(b.gateway.events).toHaveLength(2);
		b.gateway.events.length = 0;
		expect((await play(group.id, 'group0')).status).toBe(200);
		expect(await deps.kv.readTrending(`dm:${b.sender.userId}`, now)).toMatchObject([{soundId: sound.id, count: 2}]);
		expect(b.gateway.events).toHaveLength(3);
		b.gateway.events.length = 0;
		const id = 'favorite-dedupe-00001';
		expect((await play(b.channel.id, 'c0', b.sender.token, id)).status).toBe(200);
		const listener = b.gateway.events.find((event) => event.userId === b.members[1].userId)!;
		const url = (listener.data as {url: string}).url;
		const parsed = `http://test${url.slice(url.indexOf('/tetatet-soundboard/'))}`;
		expect(
			verifySoundboardUrl(parsed, {secret: Config.mediaProxy.secretKey, nowSeconds: Math.floor(now / 1000)})?.userId,
		).toBe(b.members[1].userId);
		const forged = new URL(parsed);
		forged.searchParams.set('u', b.sender.userId);
		expect(
			verifySoundboardUrl(forged.toString(), {secret: Config.mediaProxy.secretKey, nowSeconds: Math.floor(now / 1000)}),
		).toBeNull();
		now -= 61000;
		expect(await (await play(b.channel.id, 'c0', b.sender.token, id)).json()).toMatchObject({duplicate: true});
		expect(await deps.kv.listExternalPlays(b.guild.id, now)).toMatchObject([{soundId: sound.id, lastMs: now}]);
		expect(await deps.kv.readTrending(`g:${b.guild.id}`, now)).toMatchObject([{soundId: sound.id, count: 1}]);
		expect(await deps.kv.readTrending(`g:${a.guild.id}`, now)).toEqual([]);
		const denied = async (code: string) => {
			const count = b.gateway.events.length;
			const rejectedId = `rejected-play-${String(++sequence).padStart(8, '0')}`;
			const response = await play(b.channel.id, 'c0', b.sender.token, rejectedId);
			const state = deps.kv as unknown as {
				plays: Map<string, unknown>;
				windows: Map<string, {entries: Map<string, number>}>;
				cooldowns: Map<string, {entry: string}>;
			};
			expect(state.plays.has(`${b.sender.userId}:${rejectedId}`)).toBe(false);
			expect(state.windows.get(`m:${b.sender.userId}`)?.entries.has(rejectedId) ?? false).toBe(false);
			expect(state.windows.get(`c:${b.channel.id}`)?.entries.has(`${b.sender.userId}:${rejectedId}`) ?? false).toBe(
				false,
			);
			expect([...state.cooldowns.values()].some((v) => v.entry === `${b.sender.userId}:${rejectedId}`)).toBe(false);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({code});
			expect(b.gateway.events).toHaveLength(count);
		};
		expect(await (await play(b.channel.id, 'c2', b.members[2].token)).json()).toMatchObject({
			code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE',
		});
		expect((await req(policy, 'PATCH', b.owner.token, {allow_external: false})).status).toBe(200);
		expect(await (await play(b.channel.id, 'c2', b.members[2].token)).json()).toMatchObject({
			code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE',
		});
		await denied('SOUNDBOARD_EXTERNAL_DISABLED');
		expect((await req(block, 'PUT', b.owner.token)).status).toBe(204);
		await denied('SOUNDBOARD_EXTERNAL_DISABLED');
		expect((await req(policy, 'PATCH', b.owner.token, {allow_external: true})).status).toBe(200);
		await denied('SOUNDBOARD_SOUND_BLOCKED');
		expect((await req(block, 'DELETE', b.owner.token)).status).toBe(204);
		expect((await play(b.channel.id, 'c0')).status).toBe(200);
		expect((await req(fav, 'DELETE', b.sender.token)).status).toBe(200);
		expect((await play(aChannel.id, 'a0')).status).toBe(200);
		const aBlock = `/tetatet/soundboard/guilds/${a.guild.id}/blocks/${sound.id}`;
		expect((await req(aBlock, 'PUT', a.owner.token)).status).toBe(204);
		expect(await (await play(aChannel.id, 'a0')).json()).toMatchObject({code: 'SOUNDBOARD_SOUND_BLOCKED'});
		expect((await req(fav, 'PUT', b.sender.token)).status).toBe(200);
		await leaveGuild(harness, b.sender.token, a.guild.id);
		expect((await play(aChannel.id, 'a0')).status).toBe(404);
		expect(await (await play(dm.id, 'dm0')).json()).toMatchObject({code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE'});
		await denied('SOUNDBOARD_SOUND_NOT_PLAYABLE');
		expect(await (await req('/tetatet/soundboard/@me', 'GET', b.sender.token)).json()).toMatchObject({favorites: []});
		expect(await (await b.picker()).json()).toMatchObject({favorites: []});
	} finally {
		await harness.shutdown();
	}
});
