// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {acceptInvite, createChannelInvite} from '@app/api/guild/tests/GuildTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, expect, it} from 'vitest';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

afterEach(() => resetSoundboardTestServices());
it('builds DM and community sections with playable pins, favorites, defaults and shared URLs', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const a = await setupSoundboardGuild(harness);
		const invite = await createChannelInvite(harness, a.owner.token, a.guild.system_channel_id!);
		await acceptInvite(harness, b.sender.token, invite.code);
		const favorite = (await (await uploadGuildSound(harness, a.owner.token, a.guild.id)).json()) as {id: string};
		const foreignDefault = (await (await uploadGuildSound(harness, a.owner.token, a.guild.id)).json()) as {id: string};
		const own = (await (await uploadGuildSound(harness, b.owner.token, b.guild.id)).json()) as {id: string};
		const blocked = (await (await uploadGuildSound(harness, b.owner.token, b.guild.id)).json()) as {id: string};
		const request = (path: string, method: string, token: string, body?: object) =>
			harness.requestJson({path, method, headers: {authorization: token}, ...(body ? {body} : {})});
		expect(
			(
				await request(`/tetatet/soundboard/guilds/${a.guild.id}/sounds/${foreignDefault.id}`, 'PATCH', a.owner.token, {
					is_default: true,
				})
			).status,
		).toBe(200);
		const secondPersonal = (await (
			await request('/tetatet/soundboard/@me/sounds', 'POST', b.sender.token, {
				name: 'second',
				audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200, amplitude: 0.2})).toString('base64'),
			})
		).json()) as {id: string};
		for (const sound of [own, blocked])
			expect(
				(
					await request(`/tetatet/soundboard/guilds/${b.guild.id}/sounds/${sound.id}`, 'PATCH', b.owner.token, {
						is_default: true,
					})
				).status,
			).toBe(200);
		expect((await request(`/tetatet/soundboard/@me/favorites/${favorite.id}`, 'PUT', b.sender.token)).status).toBe(200);
		expect(
			(
				await request('/tetatet/soundboard/@me/pins', 'PUT', b.sender.token, {
					slots: [
						{kind: 'personal', id: b.sound.id},
						null,
						{kind: 'favorite', id: favorite.id},
						{kind: 'default', id: foreignDefault.id},
					],
				})
			).status,
		).toBe(200);
		await createFriendship(harness, b.sender, b.members[1]);
		const dm = await createGroupDmChannel(harness, b.sender.token, [b.members[1].userId]);
		const dmPicker = (await (
			await request(`/tetatet/soundboard/channels/${dm.id}/picker`, 'GET', b.sender.token)
		).json()) as {
			pinned: Array<{id: string; url: string}>;
			favorites: Array<{id: string; url: string}>;
			defaults: Array<unknown>;
			personal: Array<{id: string}>;
		};
		expect(dmPicker.pinned.map((x) => x.id)).toEqual([b.sound.id, favorite.id]);
		expect(dmPicker.defaults).toEqual([]);
		expect(dmPicker.personal.map((entry) => entry.id)).toEqual([b.sound.id, secondPersonal.id]);
		expect(dmPicker.favorites[0].url).toBe(dmPicker.pinned[1].url);
		for (const entry of dmPicker.pinned) {
			const url = `http://test${entry.url.slice(entry.url.indexOf('/tetatet-soundboard/'))}`;
			const options = {secret: Config.mediaProxy.secretKey, nowSeconds: Math.floor(Date.now() / 1000)};
			expect(verifySoundboardUrl(url, options)?.userId).toBe(b.sender.userId);
			const forged = new URL(url);
			forged.searchParams.set('u', b.members[1].userId);
			expect(verifySoundboardUrl(forged.toString(), options)).toBeNull();
		}
		expect(
			(await request(`/tetatet/soundboard/guilds/${b.guild.id}/blocks/${blocked.id}`, 'PUT', b.owner.token)).status,
		).toBe(204);
		expect(
			(
				await request(`/tetatet/soundboard/guilds/${b.guild.id}/policy`, 'PATCH', b.owner.token, {
					allow_personal: false,
				})
			).status,
		).toBe(200);
		expect(await (await b.picker()).json()).toMatchObject({
			pinned: [{id: favorite.id}],
			defaults: [{id: own.id}],
			favorites: [{id: favorite.id}],
			personal: [],
		});
		expect(
			(
				await request(`/tetatet/soundboard/guilds/${b.guild.id}/policy`, 'PATCH', b.owner.token, {
					allow_external: false,
				})
			).status,
		).toBe(200);
		expect(await (await b.picker()).json()).toMatchObject({pinned: [], favorites: [], defaults: [{id: own.id}]});
	} finally {
		await harness.shutdown();
	}
});
