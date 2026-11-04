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
