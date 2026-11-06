// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {acceptInvite, createChannelInvite} from '@app/api/guild/tests/GuildTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, expect, it, vi} from 'vitest';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

afterEach(() => {
	resetSoundboardTestServices();
	vi.restoreAllMocks();
});

it.each(['recordRecentPlay', 'recordTrendingPlay'] as const)(
	'records an external favorite play when %s fails',
	async (failedWrite) => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const destination = await setupGuildCall(harness);
			const source = await setupSoundboardGuild(harness);
			const invite = await createChannelInvite(harness, source.owner.token, source.guild.system_channel_id!);
			await acceptInvite(harness, destination.sender.token, invite.code);
			const sound = (await (await uploadGuildSound(harness, source.owner.token, source.guild.id)).json()) as {
				id: string;
			};
			expect(
				(
					await harness.requestJson({
						path: `/tetatet/soundboard/@me/favorites/${sound.id}`,
						method: 'PUT',
						headers: {authorization: destination.sender.token},
					})
				).status,
			).toBe(200);
			const now = Date.now();
			deps.setNow(now);
			vi.spyOn(deps.kv, failedWrite).mockRejectedValueOnce(new Error('injected'));
			expect((await destination.play(destination.sender, 'c0', 'external-failure-0001', sound.id)).status).toBe(200);
			expect(await deps.kv.listExternalPlays(destination.guild.id, now)).toEqual([
				{soundId: sound.id, senderId: destination.sender.userId, lastMs: now},
			]);
		} finally {
			await harness.shutdown();
		}
	},
);
it('builds DM and community sections with playable pins, favorites, defaults and shared URLs', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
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
					scope: 'dm',
					slots: [{kind: 'personal', id: b.sound.id}, null, {kind: 'favorite', id: favorite.id}],
				})
			).status,
		).toBe(200);
		expect(
			(
				await request('/tetatet/soundboard/@me/pins', 'PUT', b.sender.token, {
					scope: b.guild.id,
					slots: [
						{kind: 'personal', id: b.sound.id},
						{kind: 'favorite', id: favorite.id},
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
		const now = Date.now() + 1000;
		deps.setNow(now);
		expect(
			(await request(`/tetatet/soundboard/guilds/${b.guild.id}/policy`, 'PATCH', b.owner.token, {cooldown_s: 0}))
				.status,
		).toBe(200);
		for (const [index, id] of [b.sound.id, own.id, favorite.id].entries()) {
			deps.setNow(now + index);
			expect((await b.play(b.sender, 'c0', `picker-stats-play-000${index}`, id)).status).toBe(200);
		}
		const stats = await (await b.picker()).json();
		expect(stats).toMatchObject({
			recent: [{id: favorite.id}, {id: own.id}, {id: b.sound.id}],
			play_counts: [{id: favorite.id}, {id: own.id}, {id: b.sound.id}],
		});
		expect(await (await b.picker(b.members[1])).json()).toMatchObject({recent: [], play_counts: [{id: own.id}]});
		expect(await deps.kv.listExternalPlays(b.guild.id, now + 2)).toMatchObject([
			{soundId: favorite.id, senderId: b.sender.userId},
		]);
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
			community: [{id: own.id}],
			defaults: [],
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
		expect(await (await b.picker()).json()).toMatchObject({
			pinned: [],
			favorites: [],
			community: [{id: own.id}],
			defaults: [],
		});
	} finally {
		await harness.shutdown();
	}
});

it('builds a full picker with bounded distinct sound reads and one URL per sound', async () => {
	const {vi} = await import('vitest');
	const {generateSnowflake} = await import('@fluxer/snowflake/src/Snowflake');
	const {SoundboardPickerResponse} = await import('@fluxer/schema/src/domains/tetatet/SoundboardSchemas');
	const {sharedTestLogger} = await import('@app/api/test/mocks/NoopLogger');
	const {SoundboardRepository} = await import('../SoundboardRepository');
	const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
	const signer = await import('../SoundboardUrlSigner');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const others = await Promise.all(Array.from({length: 3}, () => setupSoundboardGuild(harness)));
		for (const other of others) {
			const invite = await createChannelInvite(harness, other.owner.token, other.guild.system_channel_id!);
			await acceptInvite(harness, ctx.sender.token, invite.code);
		}
		const repo = new SoundboardRepository();
		const refs = new SoundboardReferenceRepository();
		const base = (await repo.getSound(BigInt(ctx.sound.id)))!;
		const ids = new Set([ctx.sound.id]);
		const personal: Array<string> = [ctx.sound.id];
		const communityIds: Array<string> = [];
		for (let i = 0; i < 100; i++) {
			for (const kind of ['community', 'favorite', ...(i < 99 ? ['personal'] : [])]) {
				const id = generateSnowflake();
				ids.add(String(id));
				let owner = ctx.sender.userId;
				if (kind === 'community') owner = ctx.guild.id;
				if (kind === 'favorite') owner = others[i % others.length].guild.id;
				if (kind === 'community') communityIds.push(String(id));
				await repo.insertSound({
					...base,
					sound_id: id,
					owner_kind: kind === 'personal' ? 'user' : 'guild',
					owner_id: BigInt(owner),
					created_at: new Date(base.created_at.getTime() + i),
					is_default: kind === 'community' && i === 0,
				});
				if (kind === 'favorite')
					await refs.insertFavorite({
						user_id: BigInt(ctx.sender.userId),
						guild_id: BigInt(owner),
						sound_id: id,
						created_at: new Date(base.created_at.getTime() + i),
					});
				if (kind === 'personal') personal.push(String(id));
			}
		}
		await (await ctx.picker()).json();
		await refs.putScopePins(
			BigInt(ctx.sender.userId),
			ctx.guild.id,
			personal.slice(0, 10).map((id) => ({kind: 'personal', id})),
			0,
			new Date(),
		);
		const single = vi.spyOn(SoundboardRepository.prototype, 'getSound');
		const bulk = vi.spyOn(SoundboardRepository.prototype, 'getSounds');
		const urls = vi.spyOn(signer, 'mintSoundboardUrl');
		const log = vi.spyOn(sharedTestLogger, 'info') as unknown as {mock: {calls: Array<Array<unknown>>}};
		const response = await ctx.picker();
		const body = await response.text();
		const picker = SoundboardPickerResponse.parse(JSON.parse(body));
		expect(picker.community.map((sound) => sound.id)).toEqual(communityIds);
		expect(picker.community.every((sound) => !sound.is_default && !!sound.url)).toBe(true);
		expect(picker.personal).toHaveLength(100);
		expect(picker.favorites).toHaveLength(100);
		expect(picker).toMatchObject({trending: [], defaults: []});
		expect(single).not.toHaveBeenCalled();
		expect(bulk.mock.calls.length).toBeLessThanOrEqual(3);
		const queried = bulk.mock.calls.flatMap(([values]) => values.map(String));
		expect(queried).toHaveLength(ids.size);
		expect(new Set(queried)).toEqual(ids);
		expect(urls).toHaveBeenCalledTimes(ids.size);
		expect(
			log.mock.calls.some(
				([data, message]) =>
					message === 'soundboard picker built' &&
					(data as {sound_queries: number}).sound_queries === bulk.mock.calls.length &&
					typeof (data as {build_ms: number}).build_ms === 'number',
			),
		).toBe(true);
		console.info(`full picker response: ${Buffer.byteLength(body)} bytes`);
		vi.restoreAllMocks();
	} finally {
		await harness.shutdown();
	}
});

it('keeps hidden pins in their slots, nulls stale pins without writing, and filters stats', async () => {
	const {vi} = await import('vitest');
	const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		await ctx.picker();
		const refs = new SoundboardReferenceRepository();
		const userId = BigInt(ctx.sender.userId);
		const slots = [
			{kind: 'personal' as const, id: ctx.sound.id},
			{kind: 'personal' as const, id: '123'},
		];
		const version = await refs.putScopePins(userId, ctx.guild.id, slots, 0, new Date());
		await harness.requestJson({
			path: `/tetatet/soundboard/guilds/${ctx.guild.id}/policy`,
			method: 'PATCH',
			headers: {authorization: ctx.owner.token},
			body: {allow_personal: false},
		});
		await deps.kv.recordRecentPlay(ctx.sender.userId, ctx.sound.id, Date.now());
		await deps.kv.recordTrendingPlay(`g:${ctx.guild.id}`, ctx.sound.id, Date.now());
		const picker = await (await ctx.picker()).json();
		expect(picker).toMatchObject({
			pin_version: version,
			pin_slots: [slots[0], null],
			pinned: [],
			personal: [],
			recent: [],
			play_counts: [],
		});
		expect((await refs.getScopePins(userId, ctx.guild.id))?.slots).toEqual(slots);
		vi.spyOn(deps.kv, 'readRecentPlays').mockRejectedValueOnce(new Error('injected'));
		expect(await (await ctx.picker()).json()).toMatchObject({recent: []});
		vi.restoreAllMocks();
	} finally {
		await harness.shutdown();
	}
});

it('falls back to legacy pins while migration is locked, then migrates on the next load', async () => {
	const {upsertOne} = await import('@app/api/database/CassandraQueryExecution');
	const {Db} = await import('@app/api/database/CassandraTypes');
	const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
	const {TetatetSoundboardUser} = await import('../SoundboardTables');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		const userId = BigInt(ctx.sender.userId);
		const ref = {kind: 'personal' as const, id: ctx.sound.id};
		await upsertOne(TetatetSoundboardUser.patchByPk({user_id: userId}, {pins: Db.set(JSON.stringify([ref]))}));
		const refs = new SoundboardReferenceRepository();
		await deps.kv.withLock(`sb:pin:${userId}`, 10, async () => {
			expect(await (await ctx.picker()).json()).toMatchObject({
				pin_slots: [ref],
				pinned: [{id: ref.id}],
				pin_version: 0,
			});
			expect(await refs.getScopePins(userId, ctx.guild.id)).toBeNull();
			expect((await refs.getUserSettings(userId)).pinsMigratedAt).toBeNull();
		});
		const picker = (await (await ctx.picker()).json()) as {pin_version: number};
		expect(picker).toMatchObject({pin_slots: [ref], pinned: [{id: ref.id}]});
		expect(picker.pin_version).toBeGreaterThan(0);
	} finally {
		await harness.shutdown();
	}
});
