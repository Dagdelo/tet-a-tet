// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {
	acceptInvite,
	addMemberRole,
	createChannelInvite,
	getRoles,
	removeMemberRole,
} from '@app/api/guild/tests/GuildTestUtils';
import {getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SOUNDBOARD_POLICY_DEFAULTS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {afterEach, describe, expect, it} from 'vitest';
import {getSoundboardPolicyRepository} from '../SoundboardPolicyRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

afterEach(() => resetSoundboardTestServices());

async function setup() {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	await installSoundboardTestServices(harness);
	const ctx = await setupGuildCall(harness);
	await createFriendship(harness, ctx.sender, ctx.members[1]);
	const dm = await createGroupDmChannel(harness, ctx.sender.token, [ctx.members[1].userId]);
	ctx.gateway.rosters.set(dm.id, [{userId: ctx.sender.userId, connectionId: 'dm', channelId: dm.id}]);
	const playDm = (connection = 'dm', soundId = ctx.sound.id) =>
		harness.requestJson({
			method: 'POST',
			path: `/tetatet/soundboard/channels/${dm.id}/plays`,
			headers: {authorization: ctx.sender.token},
			body: {sound_id: soundId, connection_id: connection, play_id: 'authorization-dm-0001'},
		});
	return {harness, ctx, playDm, dm};
}

describe('in the call', () => {
	it('requires the exact DM and community connection and membership', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			expect(await (await playDm('missing')).json()).toMatchObject({code: 'SOUNDBOARD_NOT_IN_CALL'});
			expect(await (await ctx.play(ctx.sender, 'missing')).json()).toMatchObject({code: 'SOUNDBOARD_NOT_IN_CALL'});
			expect((await ctx.play(ctx.outsider, 'c7')).status).toBe(404);
		} finally {
			await harness.shutdown();
		}
	});
});

describe('USE_SOUNDBOARD', () => {
	it('requires it in a community but not a DM', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			await ctx.deny(ctx.sender.userId, Permissions.USE_SOUNDBOARD);
			expect((await playDm()).status).toBe(200);
			expect(await (await ctx.play()).json()).toMatchObject({
				code: 'SOUNDBOARD_MISSING_PERMISSION',
				permission: 'USE_SOUNDBOARD',
			});
		} finally {
			await harness.shutdown();
		}
	});
});

describe('SPEAK, server mute, suppress and timeout', () => {
	it('does not apply guild permissions to a DM and requires SPEAK in a community', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			await ctx.deny(ctx.sender.userId, Permissions.SPEAK);
			expect((await playDm()).status).toBe(200);
			expect(await (await ctx.play()).json()).toMatchObject({
				code: 'SOUNDBOARD_MISSING_PERMISSION',
				permission: 'SPEAK',
			});
		} finally {
			await harness.shutdown();
		}
	});
	it.each(['mute', 'suppress'] as const)('rejects community %s', async (flag) => {
		const {harness, ctx, playDm} = await setup();
		try {
			ctx.gateway.rosters.get(ctx.channel.id)![0][flag] = true;
			expect((await playDm()).status).toBe(200);
			expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_MUTED', reason: flag});
		} finally {
			await harness.shutdown();
		}
	});
	it('ignores a guild timeout in a DM and rejects it in a community', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			const repo = getGuildRepository();
			const member = await repo.getMember(createGuildID(BigInt(ctx.guild.id)), createUserID(BigInt(ctx.sender.userId)));
			await repo.upsertMember({...member!.toRow(), communication_disabled_until: new Date(Date.now() + 3600000)});
			expect((await playDm()).status).toBe(200);
			expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_TIMED_OUT'});
		} finally {
			await harness.shutdown();
		}
	});
});

describe('self-deafen', () => {
	it('rejects in both call types', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			ctx.gateway.rosters.get(ctx.channel.id)![0].selfDeaf = true;
			const dmRoster = [...ctx.gateway.rosters.values()].find((entries) => entries[0]?.connectionId === 'dm')!;
			dmRoster[0].selfDeaf = true;
			expect(await (await playDm()).json()).toMatchObject({code: 'SOUNDBOARD_DEAFENED'});
			expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_DEAFENED'});
		} finally {
			await harness.shutdown();
		}
	});
});

describe('own personal sound', () => {
	it('allows DM and obeys the community toggle', async () => {
		const {harness, ctx, playDm, dm} = await setup();
		try {
			const picker = await harness.requestJson({
				path: `/tetatet/soundboard/channels/${dm.id}/picker`,
				headers: {authorization: ctx.sender.token},
			});
			expect(await picker.json()).not.toHaveProperty('personal_allowed');
			expect((await playDm()).status).toBe(200);
			await getSoundboardPolicyRepository().upsertPolicy(
				createGuildID(BigInt(ctx.guild.id)),
				{...SOUNDBOARD_POLICY_DEFAULTS, allow_personal: false},
				null,
				new Date(),
			);
			expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_PERSONAL_DISABLED'});
			await getSoundboardPolicyRepository().upsertPolicy(
				createGuildID(BigInt(ctx.guild.id)),
				{...SOUNDBOARD_POLICY_DEFAULTS},
				null,
				new Date(),
			);
			expect((await ctx.play()).status).toBe(200);
		} finally {
			await harness.shutdown();
		}
	});
});

describe("someone else's personal sound", () => {
	it('rejects in both call types', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			const upload = await harness.requestJson({
				method: 'POST',
				path: '/tetatet/soundboard/@me/sounds',
				headers: {authorization: ctx.members[1].token},
				body: {name: 'other', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
			});
			expect(upload.status).toBe(201);
			const other = (await upload.json()) as {id: string};
			expect(await (await playDm('dm', other.id)).json()).toMatchObject({code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE'});
			expect(await (await ctx.play(ctx.members[1], 'c1', 'other-owner-00000001')).json()).toMatchObject({
				code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE',
			});
		} finally {
			await harness.shutdown();
		}
	});
});

describe('community and operation authorization', () => {
	it('allows this community sound and rejects it in a DM or another community', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			const uploaded = await uploadGuildSound(harness, ctx.owner.token, ctx.guild.id);
			expect(uploaded.status).toBe(201);
			const sound = (await uploaded.json()) as {id: string};
			expect((await ctx.play(ctx.sender, 'c0', 'own-guild-000000001', sound.id)).status).toBe(200);
			expect(await (await playDm('dm', sound.id)).json()).toMatchObject({code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE'});
			const other = await setupSoundboardGuild(harness);
			const foreign = (await (await uploadGuildSound(harness, other.owner.token, other.guild.id)).json()) as {
				id: string;
			};
			expect(await (await ctx.play(ctx.sender, 'c0', 'other-guild-0000001', foreign.id)).json()).toMatchObject({
				code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE',
			});
		} finally {
			await harness.shutdown();
		}
	});
	it('rejects a blocked community sound', async () => {
		const {harness, ctx} = await setup();
		try {
			const sound = (await (await uploadGuildSound(harness, ctx.owner.token, ctx.guild.id)).json()) as {id: string};
			const path = `/tetatet/soundboard/guilds/${ctx.guild.id}/blocks/${sound.id}`;
			expect((await harness.requestJson({path, method: 'PUT', headers: {authorization: ctx.owner.token}})).status).toBe(
				204,
			);
			expect(await (await ctx.play(ctx.sender, 'c0', 'blocked-own-sound-001', sound.id)).json()).toMatchObject({
				code: 'SOUNDBOARD_SOUND_BLOCKED',
			});
		} finally {
			await harness.shutdown();
		}
	});
	it('allows a favorite in a DM and obeys policy and blocks in another community', async () => {
		const {harness, ctx, playDm} = await setup();
		try {
			const other = await setupSoundboardGuild(harness);
			const invite = await createChannelInvite(harness, other.owner.token, other.guild.system_channel_id!);
			await acceptInvite(harness, ctx.sender.token, invite.code);
			const sound = (await (await uploadGuildSound(harness, other.owner.token, other.guild.id)).json()) as {id: string};
			expect(
				(
					await harness.requestJson({
						path: `/tetatet/soundboard/@me/favorites/${sound.id}`,
						method: 'PUT',
						headers: {authorization: ctx.sender.token},
					})
				).status,
			).toBe(200);
			expect((await playDm('dm', sound.id)).status).toBe(200);
			expect((await ctx.play(ctx.sender, 'c0', 'favorite-other-00001', sound.id)).status).toBe(200);
			await getSoundboardPolicyRepository().upsertPolicy(
				createGuildID(BigInt(ctx.guild.id)),
				{...SOUNDBOARD_POLICY_DEFAULTS, allow_external: false},
				null,
				new Date(),
			);
			expect(await (await ctx.play(ctx.sender, 'c0', 'favorite-other-00002', sound.id)).json()).toMatchObject({
				code: 'SOUNDBOARD_EXTERNAL_DISABLED',
			});
			await getSoundboardPolicyRepository().upsertPolicy(
				createGuildID(BigInt(ctx.guild.id)),
				SOUNDBOARD_POLICY_DEFAULTS,
				null,
				new Date(),
			);
			expect(
				(
					await harness.requestJson({
						path: `/tetatet/soundboard/guilds/${ctx.guild.id}/blocks/${sound.id}`,
						method: 'PUT',
						headers: {authorization: ctx.owner.token},
					})
				).status,
			).toBe(204);
			expect(await (await ctx.play(ctx.sender, 'c0', 'favorite-other-00003', sound.id)).json()).toMatchObject({
				code: 'SOUNDBOARD_SOUND_BLOCKED',
			});
		} finally {
			await harness.shutdown();
		}
	});
	it('requires MANAGE_EXPRESSIONS to block a sound', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {guild, owner, plain, manager} = await setupSoundboardGuild(harness);
			const sound = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const path = `/tetatet/soundboard/guilds/${guild.id}/blocks/${sound.id}`;
			const block = (token: string) => harness.requestJson({path, method: 'PUT', headers: {authorization: token}});
			expect(await (await block(plain.token)).json()).toMatchObject({permission: 'MANAGE_EXPRESSIONS'});
			expect((await block(manager.token)).status).toBe(204);
		} finally {
			await harness.shutdown();
		}
	});

	it('rejects personal update and delete by a non-owner', async () => {
		const {harness, ctx} = await setup();
		try {
			for (const method of ['PATCH', 'DELETE'] as const) {
				const response = await harness.requestJson({
					path: `/tetatet/soundboard/@me/sounds/${ctx.sound.id}`,
					method,
					headers: {authorization: ctx.members[1].token},
					...(method === 'PATCH' ? {body: {name: 'no'}} : {}),
				});
				expect(response.status).toBe(404);
			}
		} finally {
			await harness.shutdown();
		}
	});
	it('requires CREATE_EXPRESSIONS for creation and own edits and deletion', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {guild, creator, plain, owner} = await setupSoundboardGuild(harness);
			expect((await uploadGuildSound(harness, plain.token, guild.id)).status).toBe(403);
			const response = await uploadGuildSound(harness, creator.token, guild.id);
			expect(response.status).toBe(201);
			const sound = (await response.json()) as {id: string};
			const path = `/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`;
			expect(
				(
					await harness.requestJson({
						path,
						method: 'PATCH',
						headers: {authorization: creator.token},
						body: {name: 'updated'},
					})
				).status,
			).toBe(200);
			const role = (await getRoles(harness, owner.token, guild.id)).find((r) => r.name === 'sound-0')!;
			await removeMemberRole(harness, owner.token, guild.id, creator.userId, role.id);
			for (const method of ['PATCH', 'DELETE'] as const) {
				const denied = await harness.requestJson({
					path,
					method,
					headers: {authorization: creator.token},
					...(method === 'PATCH' ? {body: {name: 'denied'}} : {}),
				});
				expect(denied.status).toBe(403);
				expect(await denied.json()).toMatchObject({permission: 'CREATE_EXPRESSIONS'});
			}
			await addMemberRole(harness, owner.token, guild.id, creator.userId, role.id);
			expect(
				(await harness.requestJson({path, method: 'DELETE', headers: {authorization: creator.token}})).status,
			).toBe(204);
		} finally {
			await harness.shutdown();
		}
	});
	it('requires MANAGE_EXPRESSIONS for others and defaults', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {guild, creator, manager, owner} = await setupSoundboardGuild(harness);
			const sound = (await (await uploadGuildSound(harness, creator.token, guild.id)).json()) as {id: string};
			const path = `/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`;
			for (const body of [{is_default: true}, {name: 'other'}]) {
				const token = 'is_default' in body ? creator.token : owner.token;
				if ('is_default' in body) {
					const response = await harness.requestJson({path, method: 'PATCH', headers: {authorization: token}, body});
					expect(response.status).toBe(200);
					expect(await response.json()).toMatchObject({is_default: false});
				}
				expect(
					(await harness.requestJson({path, method: 'PATCH', headers: {authorization: manager.token}, body})).status,
				).toBe(200);
			}
			const other = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const otherPath = `/tetatet/soundboard/guilds/${guild.id}/sounds/${other.id}`;
			for (const method of ['PATCH', 'DELETE'] as const) {
				const response = await harness.requestJson({
					path: otherPath,
					method,
					headers: {authorization: creator.token},
					...(method === 'PATCH' ? {body: {name: 'no'}} : {}),
				});
				expect(await response.json()).toMatchObject({permission: 'MANAGE_EXPRESSIONS'});
			}
			expect(
				(await harness.requestJson({path: otherPath, method: 'DELETE', headers: {authorization: manager.token}}))
					.status,
			).toBe(204);
		} finally {
			await harness.shutdown();
		}
	});
	it('requires MANAGE_GUILD for policy changes', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {guild, manager, governor} = await setupSoundboardGuild(harness);
			const patch = (token: string) =>
				harness.requestJson({
					path: `/tetatet/soundboard/guilds/${guild.id}/policy`,
					method: 'PATCH',
					headers: {authorization: token},
					body: {cooldown_s: 10},
				});
			expect(await (await patch(manager.token)).json()).toMatchObject({permission: 'MANAGE_GUILD'});
			expect((await patch(governor.token)).status).toBe(200);
		} finally {
			await harness.shutdown();
		}
	});
});
