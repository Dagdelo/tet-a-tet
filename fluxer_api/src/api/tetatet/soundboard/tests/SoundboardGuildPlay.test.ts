// SPDX-License-Identifier: AGPL-3.0-or-later

import {createGuildID, createUserID, guildIdToRoleId} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {blockUser} from '@app/api/channel/tests/ChannelTestUtils';
import {addMemberRole, createRole} from '@app/api/guild/tests/GuildTestUtils';
import {getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SoundboardSoundPlayEvent} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

afterEach(() => {
	resetSoundboardTestServices();
	vi.restoreAllMocks();
});

it('does not grant default permissions when the everyone role is missing', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const guild = createGuildID(BigInt(ctx.guild.id));
		await getGuildRepository().deleteRole(guild, guildIdToRoleId(guild));
		expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_CHANNEL'});
		const allow = await harness.requestJson({
			method: 'PUT',
			path: `/channels/${ctx.channel.id}/permissions/${ctx.sender.userId}`,
			headers: {authorization: ctx.owner.token, 'X-Fluxer-Features': 'soundboard_permission'},
			body: {type: 1, allow: String(Permissions.VIEW_CHANNEL), deny: '0'},
		});
		expect(allow.status).toBe(204);
		expect(await (await ctx.play()).json()).toMatchObject({
			code: 'SOUNDBOARD_MISSING_PERMISSION',
			permission: 'USE_SOUNDBOARD',
		});
	} finally {
		await harness.shutdown();
	}
});

it('allows the owner and an administrator despite channel overwrites', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const admin = ctx.members[1];
		const role = await createRole(harness, ctx.owner.token, ctx.guild.id, {
			name: 'admin',
			permissions: String(Permissions.ADMINISTRATOR),
		});
		await addMemberRole(harness, ctx.owner.token, ctx.guild.id, admin.userId, role.id);
		for (const [account, connection] of [
			[ctx.owner, 'owner'],
			[admin, 'c1'],
		] as const) {
			await ctx.deny(account.userId, Permissions.USE_SOUNDBOARD);
			ctx.gateway.rosters
				.get(ctx.channel.id)!
				.push({userId: account.userId, connectionId: connection, channelId: ctx.channel.id});
			const upload = await harness.requestJson({
				method: 'POST',
				path: '/tetatet/soundboard/@me/sounds',
				headers: {authorization: account.token},
				body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
			});
			expect(upload.status).toBe(201);
			const sound = (await upload.json()) as {id: string};
			expect((await ctx.play(account, connection, `admin-play-${account.userId}`, sound.id)).status).toBe(200);
		}
	} finally {
		await harness.shutdown();
	}
});

it('enforces channel permissions and timeout before claiming a play', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await ctx.deny(ctx.sender.userId, Permissions.USE_SOUNDBOARD);
		expect(await (await ctx.play()).json()).toMatchObject({
			code: 'SOUNDBOARD_MISSING_PERMISSION',
			permission: 'USE_SOUNDBOARD',
		});
		await ctx.deny(ctx.sender.userId, Permissions.SPEAK);
		expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_MISSING_PERMISSION', permission: 'SPEAK'});
		await ctx.deny(ctx.sender.userId, Permissions.VIEW_CHANNEL);
		expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_CHANNEL'});
		await ctx.deny(ctx.sender.userId, 0n);
		const guildId = createGuildID(BigInt(ctx.guild.id));
		const userId = createUserID(BigInt(ctx.sender.userId));
		const repository = getGuildRepository();
		const member = await repository.getMember(guildId, userId);
		const until = Date.now() + 3600000;
		await repository.upsertMember({...member!.toRow(), communication_disabled_until: new Date(until)});
		expect(await (await ctx.play()).json()).toMatchObject({code: 'SOUNDBOARD_TIMED_OUT'});
		expect((await ctx.picker()).status).toBe(200);
		deps.setNow(until + 1);
		expect((await ctx.play()).status).toBe(200);
		const permissionRpc = vi.spyOn(ctx.gateway, 'getUserPermissions').mockRejectedValueOnce(new Error('rpc'));
		expect((await ctx.play(ctx.sender, 'c0', 'permission-rpc-00001')).status).toBe(503);
		permissionRpc.mockRestore();
	} finally {
		await harness.shutdown();
	}
});
describe('guild play', () => {
	it('fans out once, accepts a duplicate, checks sender state and releases failed claims', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const ctx = await setupGuildCall(harness);
			const roster = ctx.gateway.rosters.get(ctx.channel.id)!;
			roster.splice(6, 1);
			roster.push({...roster[0], connectionId: 'desktop', selfDeaf: true});
			roster[3].mute = true;
			roster[4].suppress = true;
			await ctx.deny(ctx.members[1].userId, Permissions.USE_SOUNDBOARD);
			await blockUser(harness, ctx.members[5], ctx.sender.userId);
			const repository = getGuildRepository();
			const member = await repository.getMember(
				createGuildID(BigInt(ctx.guild.id)),
				createUserID(BigInt(ctx.members[2].userId)),
			);
			await repository.upsertMember({...member!.toRow(), communication_disabled_until: new Date(Date.now() + 3600000)});
			const log = vi.spyOn(sharedTestLogger, 'info') as unknown as {mock: {calls: Array<Array<unknown>>}};
			const first = await ctx.play();
			expect(first.status).toBe(200);
			const body = (await first.json()) as {url: string};
			expect(ctx.gateway.events.map((event) => event.userId).sort()).toEqual(
				[...ctx.members.slice(0, 5), ctx.outsider].map((a) => a.userId).sort(),
			);
			for (const event of ctx.gateway.events) {
				const payload = SoundboardSoundPlayEvent.parse(event.data);
				expect(payload.guild_id).toBe(ctx.guild.id);
				const url = payload.url.replace(Config.endpoints.media, 'https://example.com');
				expect(
					verifySoundboardUrl(url, {secret: Config.mediaProxy.secretKey, nowSeconds: Math.floor(Date.now() / 1000)})
						?.userId,
				).toBe(event.userId);
				const forged = new URL(url);
				forged.searchParams.set('u', ctx.members.find((a) => a.userId !== event.userId)!.userId);
				expect(
					verifySoundboardUrl(forged.toString(), {
						secret: Config.mediaProxy.secretKey,
						nowSeconds: Math.floor(Date.now() / 1000),
					}),
				).toBeNull();
			}
			expect(
				log.mock.calls.some((call) => {
					const fields = call[0] as {guild_id?: string; roster_entries?: number};
					return (
						call[1] === 'soundboard play dispatched' && fields.guild_id === ctx.guild.id && fields.roster_entries === 8
					);
				}),
			).toBe(true);
			const duplicate = await ctx.play();
			expect(await duplicate.json()).toMatchObject({duplicate: true, url: body.url});
			expect(ctx.gateway.events).toHaveLength(6);
			const state = deps.kv as unknown as {
				windows: Map<string, {entries: Map<string, number>}>;
				cooldowns: Map<string, {entry: string}>;
			};
			expect(state.windows.get(`m:${ctx.sender.userId}`)?.entries.size).toBe(1);
			expect(state.windows.get(`c:${ctx.channel.id}`)?.entries.size).toBe(1);
			expect(state.cooldowns.get(`${ctx.channel.id}:${ctx.sender.userId}`)?.entry).toBe(
				`${ctx.sender.userId}:guild-play-000000001`,
			);
			expect(await (await ctx.play(ctx.sender, 'desktop', 'deaf-play-0000000001')).json()).toMatchObject({
				code: 'SOUNDBOARD_DEAFENED',
			});
			expect(await (await ctx.play(ctx.members[3], 'c3', 'mute-play-0000000001')).json()).toMatchObject({
				code: 'SOUNDBOARD_MUTED',
				reason: 'mute',
			});
			expect(await (await ctx.play(ctx.members[4], 'c4', 'supp-play-0000000001')).json()).toMatchObject({
				code: 'SOUNDBOARD_MUTED',
				reason: 'suppress',
			});
			expect(await (await ctx.play(ctx.members[1], 'c1', 'denied-play-00000001')).json()).toMatchObject({
				code: 'SOUNDBOARD_MISSING_PERMISSION',
				permission: 'USE_SOUNDBOARD',
			});
			expect(await (await ctx.play(ctx.members[2], 'c2', 'timeout-play-0000001')).json()).toMatchObject({
				code: 'SOUNDBOARD_TIMED_OUT',
			});
			expect(await (await ctx.play(ctx.outsider, 'c7', 'outsider-00000000001')).json()).toMatchObject({
				code: 'SOUNDBOARD_UNKNOWN_CHANNEL',
			});
			const spy = vi.spyOn(ctx.gateway, 'getVoiceStatesForChannel').mockRejectedValueOnce(new Error('rpc'));
			expect((await ctx.play(ctx.sender, 'c0', 'retry-play-000000001')).status).toBe(503);
			spy.mockRestore();
			deps.setNow(Date.now() + 4000);
			expect((await ctx.play(ctx.sender, 'c0', 'retry-play-000000001')).status).toBe(200);
		} finally {
			await harness.shutdown();
		}
	});
});
