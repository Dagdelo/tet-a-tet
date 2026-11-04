// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createChannelID, createGuildID, guildIdToRoleId} from '@app/api/BrandedTypes';
import {createChannel, createGuild, createRole} from '@app/api/guild/tests/GuildTestUtils';
import {getChannelRepository, getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {ChannelTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {GuildResponse} from '@fluxer/schema/src/domains/guild/GuildResponseSchemas';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

describe('soundboard permission defaults and protection', () => {
	let harness: ApiTestHarness;
	beforeAll(async () => {
		harness = await createApiTestHarness();
	});
	beforeEach(async () => {
		await harness.reset();
	});
	afterAll(async () => {
		await harness?.shutdown();
	});

	it('defaults new guilds and roles without an everyone role to the permission', async () => {
		const owner = await createTestAccount(harness);
		const guild = await createGuild(harness, owner.token, 'Defaults');
		const id = createGuildID(BigInt(guild.id));
		const repo = getGuildRepository();
		expect((await repo.getRole(guildIdToRoleId(id), id))!.permissions & Permissions.USE_SOUNDBOARD).not.toBe(0n);
		await repo.deleteRole(id, guildIdToRoleId(id));
		const role = await createRole(harness, owner.token, guild.id, {name: 'Default role'});
		expect(BigInt(role.permissions) & Permissions.USE_SOUNDBOARD).not.toBe(0n);
	});

	it.each([undefined, Permissions.VIEW_CHANNEL.toString()])(
		'uses the template permission when supplied: %s',
		async (permissions) => {
			const owner = await createTestAccount(harness);
			const guild = await createBuilder<GuildResponse>(harness, owner.token)
				.post('/guilds')
				.body({
					name: 'Template',
					template: {
						name: 'Source',
						description: null,
						verification_level: 0,
						default_message_notifications: 0,
						explicit_content_filter: 0,
						system_channel_id: 1,
						afk_timeout: 300,
						system_channel_flags: 0,
						roles: [{id: 0, name: '@everyone', ...(permissions === undefined ? {} : {permissions})}],
						channels: [{id: 1, type: ChannelTypes.GUILD_TEXT, name: 'general', position: 0}],
					},
				})
				.execute();
			const id = createGuildID(BigInt(guild.id));
			const role = await getGuildRepository().getRole(guildIdToRoleId(id), id);
			expect((role!.permissions & Permissions.USE_SOUNDBOARD) !== 0n).toBe(permissions === undefined);
		},
	);

	it('protects role and overwrite writes until the client advertises the feature', async () => {
		const owner = await createTestAccount(harness);
		const guild = await createGuild(harness, owner.token, 'Protection');
		const channel = await createChannel(harness, owner.token, guild.id, 'general');
		const id = createGuildID(BigInt(guild.id));
		const repo = getGuildRepository();
		const current = (await repo.getRole(guildIdToRoleId(id), id))!.permissions;
		for (const feature of [false, true]) {
			const request = createBuilder(harness, owner.token)
				.patch(`/guilds/${guild.id}/roles/${guild.id}`)
				.body({permissions: (current & ~Permissions.USE_SOUNDBOARD).toString()});
			if (feature) request.header('X-Fluxer-Features', 'soundboard_permission');
			await request.execute();
			expect(((await repo.getRole(guildIdToRoleId(id), id))!.permissions & Permissions.USE_SOUNDBOARD) !== 0n).toBe(
				!feature,
			);
			const overwrite = createBuilder(harness, owner.token)
				.put(`/channels/${channel.id}/permissions/${guild.id}`)
				.body({type: 0, allow: '0', deny: Permissions.USE_SOUNDBOARD.toString()});
			if (feature) overwrite.header('X-Fluxer-Features', 'soundboard_permission');
			await overwrite.expect(204).execute();
			const stored = await getChannelRepository().channelData.findUnique(createChannelID(BigInt(channel.id)));
			expect(
				((stored!.permissionOverwrites.get(guildIdToRoleId(id))?.deny ?? 0n) & Permissions.USE_SOUNDBOARD) !== 0n,
			).toBe(feature);
		}
	});
});
