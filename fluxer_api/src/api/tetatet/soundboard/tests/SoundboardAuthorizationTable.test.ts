// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SOUNDBOARD_POLICY_DEFAULTS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {afterEach, describe, expect, it} from 'vitest';
import {getSoundboardPolicyRepository} from '../SoundboardPolicyRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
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

describe('future sound and operation authorization', () => {
	it.todo("This community's sound (Slice 3)");
	it.todo('Favorite owned by another community (Slice 4)');
	it.todo('Any other community sound (Slice 3)');
	it.todo('Personal sound CRUD (Slice 3)');
	it.todo('Create or edit and delete own community sound (Slice 3)');
	it.todo('Edit or delete others, flag defaults, block a sound (Slice 3)');
	it.todo('Change policy (Slice 3)');
});
