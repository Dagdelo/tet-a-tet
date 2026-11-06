// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {createChannel} from '@app/api/guild/tests/GuildTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {ChannelOverwriteTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SOUNDBOARD_POLICY_DEFAULTS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {afterEach, expect, it} from 'vitest';
import {getSoundboardPolicyRepository} from '../SoundboardPolicyRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => resetSoundboardTestServices());
it('applies the personal policy and membership to the picker', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		expect(await (await ctx.picker()).json()).toMatchObject({personal_allowed: true, personal: [{id: ctx.sound.id}]});
		expect((await ctx.picker(ctx.outsider)).status).toBe(404);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			{...SOUNDBOARD_POLICY_DEFAULTS, allow_personal: false},
			null,
			new Date(),
		);
		expect(await (await ctx.picker()).json()).toMatchObject({personal_allowed: false, personal: []});
		expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_PERSONAL_DISABLED'});
		expect(ctx.gateway.events).toHaveLength(0);
		const state = deps.kv as unknown as {
			windows: Map<string, {entries: Map<string, number>}>;
			cooldowns: Map<string, unknown>;
		};
		expect(state.windows.get(`m:${ctx.sender.userId}`)?.entries.size ?? 0).toBe(0);
		expect(state.windows.get(`c:${ctx.channel.id}`)?.entries.size ?? 0).toBe(0);
		expect(state.cooldowns.size).toBe(0);
		await getSoundboardPolicyRepository().upsertPolicy(
			createGuildID(BigInt(ctx.guild.id)),
			SOUNDBOARD_POLICY_DEFAULTS,
			null,
			new Date(),
		);
		expect((await ctx.play()).status).toBe(200);
	} finally {
		await harness.shutdown();
	}
});

it('checks visibility before channel type and soundboard permission', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const deny = async (channelId: string, id: string, type: number, permission: bigint) => {
			const response = await harness.requestJson({
				method: 'PUT',
				path: `/channels/${channelId}/permissions/${id}`,
				headers: {authorization: ctx.owner.token, 'X-Fluxer-Features': 'soundboard_permission'},
				body: {type, allow: '0', deny: String(permission)},
			});
			expect(response.status).toBe(204);
		};
		await deny(ctx.channel.id, ctx.sender.userId, ChannelOverwriteTypes.MEMBER, Permissions.VIEW_CHANNEL);
		expect((await ctx.picker()).status).toBe(404);
		await deny(ctx.channel.id, ctx.sender.userId, ChannelOverwriteTypes.MEMBER, Permissions.USE_SOUNDBOARD);
		expect(await (await ctx.picker()).json()).toMatchObject({
			code: 'SOUNDBOARD_MISSING_PERMISSION',
			permission: 'USE_SOUNDBOARD',
		});
		const text = await createChannel(harness, ctx.owner.token, ctx.guild.id, 'private', 0);
		const picker = (token: string) =>
			harness.requestJson({
				path: `/tetatet/soundboard/channels/${text.id}/picker`,
				headers: {authorization: token},
			});
		expect(await (await picker(ctx.sender.token)).json()).toMatchObject({code: 'SOUNDBOARD_CHANNEL_NOT_SUPPORTED'});
		await deny(text.id, ctx.guild.id, ChannelOverwriteTypes.ROLE, Permissions.VIEW_CHANNEL);
		expect((await picker(ctx.sender.token)).status).toBe(404);
		expect((await picker(ctx.outsider.token)).status).toBe(404);
		for (const account of [ctx.sender, ctx.outsider]) {
			const response = await harness.requestJson({
				method: 'POST',
				path: `/tetatet/soundboard/channels/${text.id}/plays`,
				headers: {authorization: account.token},
				body: {sound_id: ctx.sound.id, connection_id: 'c0', play_id: 'private-text-play-001'},
			});
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_CHANNEL'});
		}
	} finally {
		await harness.shutdown();
	}
});

it('returns all live community sounds in creation and ID order', async () => {
	const {uploadGuildSound} = await import('../testing/SoundboardGuildFixtures');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const start = Date.now();
		deps.setNow(start);
		const sounds: Array<{id: string}> = [];
		for (let i = 0; i < 5; i++) {
			if (i === 2) deps.setNow(start + 1000);
			const response = await uploadGuildSound(harness, ctx.owner.token, ctx.guild.id);
			expect(response.status).toBe(201);
			sounds.push((await response.json()) as {id: string});
		}
		const mutate = (id: string, method: 'PATCH' | 'DELETE', body?: object) =>
			harness.requestJson({
				path: `/tetatet/soundboard/guilds/${ctx.guild.id}/sounds/${id}`,
				method,
				headers: {authorization: ctx.owner.token},
				...(body ? {body} : {}),
			});
		for (const sound of sounds.slice(0, 4))
			expect((await mutate(sound.id, 'PATCH', {is_default: true})).status).toBe(200);
		expect((await mutate(sounds[2].id, 'DELETE')).status).toBe(204);
		const picker = await (await ctx.picker()).json();
		expect(picker).toMatchObject({
			community: [{id: sounds[0].id}, {id: sounds[1].id}, {id: sounds[3].id}, {id: sounds[4].id}],
			defaults: [],
			pinned: [],
			trending: [],
			favorites: [],
		});
	} finally {
		await harness.shutdown();
	}
});

it('does not offer suggestions in DMs or expose pending sounds in a call', async () => {
	const {createFriendship, createGroupDmChannel} = await import('@app/api/channel/tests/ChannelTestUtils');
	const {setSuggestionsAllowed, suggestGuildSound} = await import('../testing/SoundboardGuildFixtures');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await setSuggestionsAllowed(harness, ctx.owner.token, ctx.guild.id, true);
		const created = await suggestGuildSound(harness, ctx.sender.token, ctx.guild.id, ctx.channel.id);
		expect(created.status).toBe(201);
		const suggestion = (await created.json()) as {sound: {id: string}};
		const picker = (await (await ctx.picker()).json()) as {suggestions_allowed: boolean; personal: Array<{id: string}>};
		expect(picker.suggestions_allowed).toBe(true);
		expect(picker.personal.map((sound) => sound.id)).not.toContain(suggestion.sound.id);
		expect(await (await ctx.play(ctx.sender, 'c0', 'pending-play-000001', suggestion.sound.id)).json()).toMatchObject({
			code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE',
		});
		await createFriendship(harness, ctx.sender, ctx.members[1]);
		const dm = await createGroupDmChannel(harness, ctx.sender.token, [ctx.members[1].userId]);
		const dmPicker = (await (
			await harness.requestJson({
				path: `/tetatet/soundboard/channels/${dm.id}/picker`,
				headers: {authorization: ctx.sender.token},
			})
		).json()) as Record<string, unknown>;
		expect(dmPicker).not.toHaveProperty('suggestions_allowed');
	} finally {
		await harness.shutdown();
	}
});

it('shows approved suggestions on the next picker load and never shows rejected or withdrawn ones', async () => {
	const {setSuggestionsAllowed, suggestGuildSound} = await import('../testing/SoundboardGuildFixtures');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		deps.setNow(Date.now() + 1000);
		await setSuggestionsAllowed(harness, ctx.owner.token, ctx.guild.id, true);
		const path = `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`;
		const create = async () =>
			(
				(await (await suggestGuildSound(harness, ctx.sender.token, ctx.guild.id, ctx.channel.id)).json()) as {
					sound: {id: string};
				}
			).sound.id;
		const ids = [await create(), await create(), await create()];
		const community = async () =>
			((await (await ctx.picker()).json()) as {community: Array<{id: string; is_default: boolean}>}).community;
		expect((await community()).filter((sound) => ids.includes(sound.id))).toEqual([]);
		for (const [id, action] of [
			[ids[0], 'approve'],
			[ids[1], 'reject'],
		]) {
			const response = await harness.requestJson({
				path: `${path}/${id}/${action}`,
				method: 'POST',
				headers: {authorization: ctx.owner.token},
				body: {},
			});
			expect(response.status).toBe(action === 'approve' ? 200 : 204);
		}
		expect(
			(
				await harness.requestJson({
					path: `${path}/${ids[2]}`,
					method: 'DELETE',
					headers: {authorization: ctx.sender.token},
				})
			).status,
		).toBe(200);
		expect((await community()).filter((sound) => ids.includes(sound.id))).toMatchObject([
			{id: ids[0], is_default: false},
		]);
	} finally {
		await harness.shutdown();
	}
});
