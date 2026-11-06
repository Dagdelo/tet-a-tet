// SPDX-License-Identifier: AGPL-3.0-or-later
import {describe, expect, it, vi} from 'vitest';
import {legacyPinsForScope} from '../SoundboardPinMigration';
import type {TetatetSoundRow} from '../SoundboardTables';

describe('legacy scope pin mapping', () => {
	it('copies personal pins everywhere, community pins to their owner, and favorites everywhere', () => {
		const sound = (id: bigint, owner_kind: 'user' | 'guild', owner_id: bigint) =>
			({sound_id: id, state: 'live', owner_kind, owner_id}) as TetatetSoundRow;
		const sounds = new Map([
			['1', sound(1n, 'user', 9n)],
			['2', sound(2n, 'guild', 10n)],
			['3', sound(3n, 'guild', 10n)],
		]);
		const legacy = [
			{kind: 'personal' as const, id: '1'},
			null,
			{kind: 'default' as const, id: '2'},
			{kind: 'favorite' as const, id: '3'},
		];
		const common = {
			legacy,
			userId: '9',
			sounds,
			memberGuildIds: new Set(['10', '11', '12']),
			favoriteIds: new Set(['3']),
		};
		expect(legacyPinsForScope({...common, scope: '10'})).toEqual([
			{kind: 'personal', id: '1'},
			{kind: 'community', id: '2'},
			{kind: 'community', id: '3'},
		]);
		for (const scope of ['dm', '11', '12'])
			expect(legacyPinsForScope({...common, scope})).toEqual([
				{kind: 'personal', id: '1'},
				{kind: 'favorite', id: '3'},
			]);
	});
	it('drops deleted, left-community and unfavorited legacy references', () => {
		const sounds = new Map([
			['1', {sound_id: 1n, state: 'deleted', owner_kind: 'guild', owner_id: 10n} as TetatetSoundRow],
			['2', {sound_id: 2n, state: 'live', owner_kind: 'guild', owner_id: 11n} as TetatetSoundRow],
			['3', {sound_id: 3n, state: 'live', owner_kind: 'guild', owner_id: 10n} as TetatetSoundRow],
		]);
		expect(
			legacyPinsForScope({
				legacy: [
					{kind: 'default', id: '1'},
					{kind: 'default', id: '2'},
					{kind: 'favorite', id: '3'},
				],
				scope: '10',
				userId: '9',
				sounds,
				memberGuildIds: new Set(['10']),
				favoriteIds: new Set(),
			}),
		).toEqual([]);
	});
});

describe('scope pin migration', () => {
	it('marks empty legacy pins and replaces scope edits after a rollback changes the legacy column', async () => {
		const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
		const {Db} = await import('@app/api/database/CassandraTypes');
		const {upsertOne} = await import('@app/api/database/CassandraQueryExecution');
		const {registerSoundboardRoutes} = await import('../SoundboardRoutes');
		const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
			'../testing/SoundboardTestServices'
		);
		const {setupSoundboardGuild, uploadGuildSound} = await import('../testing/SoundboardGuildFixtures');
		const {SoundboardRepository} = await import('../SoundboardRepository');
		const {generateSnowflake} = await import('@fluxer/snowflake/src/Snowflake');
		const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
		const {TetatetSoundboardUser} = await import('../SoundboardTables');
		const {ensurePinsMigrated} = await import('../SoundboardPinMigration');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {plain, guild, owner} = await setupSoundboardGuild(harness);
			const userId = BigInt(plain.userId);
			const refs = new SoundboardReferenceRepository();
			const response = await harness.requestJson({
				path: '/tetatet/soundboard/@me/pins',
				method: 'PUT',
				headers: {authorization: plain.token},
				body: {slots: []},
			});
			expect(response.status).toBe(400);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(0);

			await ensurePinsMigrated(userId);
			const initial = await refs.getUserSettings(userId);
			expect(initial.pinsMigratedAt).not.toBeNull();
			expect(initial.pinsMigratedHash).toBe(initial.legacyPinsHash);
			expect(await refs.listScopePins(userId)).toEqual([]);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(0);
			await refs.putScopePins(userId, guild.id, [null], 0, new Date());
			const uploaded = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const repo = new SoundboardRepository();
			const base = (await repo.getSound(BigInt(uploaded.id)))!;
			const personal = generateSnowflake();
			await repo.insertSound({...base, sound_id: personal, owner_kind: 'user', owner_id: userId});
			const rollback = JSON.stringify([{kind: 'personal', id: String(personal)}]);
			await upsertOne(TetatetSoundboardUser.patchByPk({user_id: userId}, {pins: Db.set(rollback)}));
			await ensurePinsMigrated(userId);
			expect((await refs.getScopePins(userId, guild.id))?.slots).toEqual([{kind: 'personal', id: String(personal)}]);
			expect((await refs.getScopePins(userId, 'dm'))?.slots).toEqual([{kind: 'personal', id: String(personal)}]);
			expect((await refs.getUserSettings(userId)).pinsMigratedHash).not.toBe(initial.pinsMigratedHash);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(1);
			await ensurePinsMigrated(userId);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(1);
		} finally {
			await harness.shutdown();
			resetSoundboardTestServices();
		}
	});
});

describe('migration recovery', () => {
	it('retries partial migration, preserves existing rows, and replaces them after a nonempty rollback edit', async () => {
		const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
		const {Db} = await import('@app/api/database/CassandraTypes');
		const {fetchOne, upsertOne} = await import('@app/api/database/CassandraQueryExecution');
		const {getUserRepository} = await import('@app/api/middleware/ServiceSingletons');
		const {generateSnowflake} = await import('@fluxer/snowflake/src/Snowflake');
		const {registerSoundboardRoutes} = await import('../SoundboardRoutes');
		const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
			'../testing/SoundboardTestServices'
		);
		const {setupSoundboardGuild, uploadGuildSound} = await import('../testing/SoundboardGuildFixtures');
		const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
		const {SoundboardRepository} = await import('../SoundboardRepository');
		const {TetatetSoundboardUser} = await import('../SoundboardTables');
		const {ensurePinsMigrated} = await import('../SoundboardPinMigration');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const id = BigInt(plain.userId);
			const uploaded = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const sounds = new SoundboardRepository();
			const base = (await sounds.getSound(BigInt(uploaded.id)))!;
			const personal = generateSnowflake();
			const otherGuild = generateSnowflake();
			const thirdGuild = generateSnowflake();
			await sounds.insertSound({...base, sound_id: personal, owner_kind: 'user', owner_id: id});
			vi.spyOn(getUserRepository(), 'getUserGuildIds').mockResolvedValue([
				BigInt(guild.id),
				otherGuild,
				thirdGuild,
			] as never);
			const refs = new SoundboardReferenceRepository();
			await refs.insertFavorite({
				user_id: id,
				sound_id: BigInt(uploaded.id),
				guild_id: BigInt(guild.id),
				created_at: new Date(),
			});
			const legacy = JSON.stringify([
				{kind: 'personal', id: String(personal)},
				null,
				{kind: 'favorite', id: uploaded.id},
				{kind: 'personal', id: String(generateSnowflake())},
			]);
			await upsertOne(TetatetSoundboardUser.patchByPk({user_id: id}, {pins: Db.set(legacy)}));
			await refs.putScopePins(id, String(thirdGuild), [null], 0, new Date());
			const original = SoundboardReferenceRepository.prototype.putScopePins;
			let calls = 0;
			const spy = vi.spyOn(SoundboardReferenceRepository.prototype, 'putScopePins').mockImplementation((...args) => {
				if (++calls === 3) return Promise.reject(new Error('injected migration failure'));
				return original.apply(refs, args);
			});
			await expect(ensurePinsMigrated(id)).rejects.toThrow('injected migration failure');
			expect((await refs.getUserSettings(id)).pinsMigratedAt).toBeNull();
			const partial = await refs.listScopePins(id);
			spy.mockRestore();
			await ensurePinsMigrated(id);
			for (const row of partial)
				expect(await refs.getScopePins(id, row.scope)).toMatchObject({slots: row.slots, version: row.version});
			const personalRef = {kind: 'personal', id: String(personal)};
			const favoriteRef = {kind: 'favorite', id: uploaded.id};
			expect((await refs.getScopePins(id, 'dm'))?.slots).toEqual([personalRef, favoriteRef]);
			expect((await refs.getScopePins(id, guild.id))?.slots).toEqual([
				personalRef,
				{kind: 'community', id: uploaded.id},
			]);
			expect((await refs.getScopePins(id, String(otherGuild)))?.slots).toEqual([personalRef, favoriteRef]);
			expect((await refs.getScopePins(id, String(thirdGuild)))?.slots).toEqual([null]);
			const query = TetatetSoundboardUser.select({where: TetatetSoundboardUser.where.eq('user_id'), limit: 1});
			expect((await fetchOne(query.bind({user_id: id})))?.pins).toBe(legacy);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(1);
			const rollback = JSON.stringify([{kind: 'default', id: uploaded.id}]);
			await refs.deleteFavorite(id, BigInt(uploaded.id));
			await upsertOne(TetatetSoundboardUser.patchByPk({user_id: id}, {pins: Db.set(rollback)}));
			await ensurePinsMigrated(id);
			expect(await refs.listScopePins(id)).toEqual([
				expect.objectContaining({scope: guild.id, slots: [{kind: 'community', id: uploaded.id}]}),
			]);
			const settings = await refs.getUserSettings(id);
			expect(settings.pinsMigratedHash).toBe(settings.legacyPinsHash);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(2);
			await ensurePinsMigrated(id);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(2);
		} finally {
			vi.restoreAllMocks();
			await harness.shutdown();
			resetSoundboardTestServices();
		}
	});
});

describe('pin writes on an unmigrated account', () => {
	it('migrates the legacy list before applying the requested scope', async () => {
		const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
		const {Db} = await import('@app/api/database/CassandraTypes');
		const {upsertOne} = await import('@app/api/database/CassandraQueryExecution');
		const {generateSnowflake} = await import('@fluxer/snowflake/src/Snowflake');
		const {registerSoundboardRoutes} = await import('../SoundboardRoutes');
		const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
			'../testing/SoundboardTestServices'
		);
		const {setupSoundboardGuild, uploadGuildSound} = await import('../testing/SoundboardGuildFixtures');
		const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
		const {SoundboardRepository} = await import('../SoundboardRepository');
		const {TetatetSoundboardUser} = await import('../SoundboardTables');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const uploaded = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const repo = new SoundboardRepository();
			const base = (await repo.getSound(BigInt(uploaded.id)))!;
			const personal = generateSnowflake();
			await repo.insertSound({...base, sound_id: personal, owner_kind: 'user', owner_id: BigInt(plain.userId)});
			const legacy = JSON.stringify([{kind: 'personal', id: String(personal)}]);
			await upsertOne(TetatetSoundboardUser.patchByPk({user_id: BigInt(plain.userId)}, {pins: Db.set(legacy)}));
			const response = await harness.requestJson({
				path: '/tetatet/soundboard/@me/pins',
				method: 'PUT',
				headers: {authorization: plain.token},
				body: {scope: 'dm', slots: []},
			});
			expect(response.status).toBe(200);
			const refs = new SoundboardReferenceRepository();
			expect((await refs.getScopePins(BigInt(plain.userId), 'dm'))?.slots).toEqual([]);
			expect((await refs.getScopePins(BigInt(plain.userId), guild.id))?.slots).toEqual([
				{kind: 'personal', id: String(personal)},
			]);
			expect((await refs.getUserSettings(BigInt(plain.userId))).pinsMigratedAt).not.toBeNull();
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(2);
		} finally {
			await harness.shutdown();
			resetSoundboardTestServices();
		}
	});
});

describe('scope pin writes', () => {
	it('isolates scopes and keeps an own-community pin when the favorite is removed', async () => {
		const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
		const {registerSoundboardRoutes} = await import('../SoundboardRoutes');
		const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
			'../testing/SoundboardTestServices'
		);
		const {setupSoundboardGuild, uploadGuildSound} = await import('../testing/SoundboardGuildFixtures');
		const {acceptInvite, createChannelInvite} = await import('@app/api/guild/tests/GuildTestUtils');
		const {generateSnowflake} = await import('@fluxer/snowflake/src/Snowflake');
		const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, plain, outsider} = await setupSoundboardGuild(harness);
			const other = await setupSoundboardGuild(harness);
			const invite = await createChannelInvite(harness, other.owner.token, other.guild.system_channel_id!);
			await acceptInvite(harness, plain.token, invite.code);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const request = (method: string, path: string, body?: object, token = plain.token) =>
				harness.requestJson({
					method,
					path: `/tetatet/soundboard/@me/${path}`,
					headers: {authorization: token},
					...(body ? {body} : {}),
				});
			expect((await request('PUT', `favorites/${id}`)).status).toBe(200);
			const ref = {kind: 'favorite', id};
			const clock = Date.now();
			deps.setNow(clock);
			const own = await request('PUT', 'pins', {scope: guild.id, slots: [ref]});
			expect(own.status).toBe(200);
			const ownBody = (await own.json()) as {pin_version: number};
			expect(ownBody).toMatchObject({scope: guild.id, slots: [{kind: 'community', id}], pins: []});
			expect(ownBody.pin_version).toBeGreaterThanOrEqual(clock);
			const again = await request('PUT', 'pins', {scope: guild.id, slots: [ref]});
			const againBody = (await again.json()) as {pin_version: number};
			expect(againBody.pin_version).toBeGreaterThan(ownBody.pin_version);
			expect((await request('PUT', 'pins', {scope: other.guild.id, slots: [ref]})).status).toBe(200);
			const dm = await request('PUT', 'pins', {scope: 'dm', slots: [ref]});
			expect(dm.status).toBe(200);
			const refs = new SoundboardReferenceRepository();
			expect((await refs.getScopePins(BigInt(plain.userId), guild.id))?.slots).toEqual([{kind: 'community', id}]);
			expect((await refs.getScopePins(BigInt(plain.userId), 'dm'))?.slots).toEqual([ref]);
			expect((await request('PUT', 'pins', {scope: guild.id, slots: []}, outsider.token)).status).toBe(404);
			const unknown = await request('PUT', 'pins', {scope: String(generateSnowflake()), slots: []});
			expect(unknown.status).toBe(404);
			expect(await unknown.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_GUILD'});
			const dmVersion = (await refs.getScopePins(BigInt(plain.userId), 'dm'))!.version;
			const otherVersion = (await refs.getScopePins(BigInt(plain.userId), other.guild.id))!.version;
			expect((await request('DELETE', `favorites/${id}`)).status).toBe(200);
			expect((await refs.getScopePins(BigInt(plain.userId), guild.id))?.slots).toEqual([{kind: 'community', id}]);
			expect((await refs.getScopePins(BigInt(plain.userId), 'dm'))?.slots).toEqual([null]);
			expect((await refs.getScopePins(BigInt(plain.userId), 'dm'))!.version).toBeGreaterThan(dmVersion);
			expect(await refs.getScopePins(BigInt(plain.userId), other.guild.id)).toMatchObject({
				slots: [null],
				version: expect.any(Number),
			});
			expect((await refs.getScopePins(BigInt(plain.userId), other.guild.id))!.version).toBeGreaterThan(otherVersion);
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(6);
		} finally {
			await harness.shutdown();
			resetSoundboardTestServices();
		}
	});
});

describe('pin route validity', () => {
	it('enforces each kind in DM, its own community, and another community', async () => {
		const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
		const {generateSnowflake} = await import('@fluxer/snowflake/src/Snowflake');
		const {acceptInvite, createChannelInvite} = await import('@app/api/guild/tests/GuildTestUtils');
		const {registerSoundboardRoutes} = await import('../SoundboardRoutes');
		const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
			'../testing/SoundboardTestServices'
		);
		const {setupSoundboardGuild, uploadGuildSound} = await import('../testing/SoundboardGuildFixtures');
		const {SoundboardRepository} = await import('../SoundboardRepository');
		const {SoundboardReferenceRepository} = await import('../SoundboardReferenceRepository');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const g = await setupSoundboardGuild(harness);
			const h = await setupSoundboardGuild(harness);
			const absent = await setupSoundboardGuild(harness);
			const invite = await createChannelInvite(harness, h.owner.token, h.guild.system_channel_id!);
			await acceptInvite(harness, g.plain.token, invite.code);
			const uploaded = (await (await uploadGuildSound(harness, g.owner.token, g.guild.id)).json()) as {id: string};
			const repo = new SoundboardRepository();
			const base = (await repo.getSound(BigInt(uploaded.id)))!;
			const own = generateSnowflake();
			const otherUser = generateSnowflake();
			const deleted = generateSnowflake();
			const notFavorite = generateSnowflake();
			const nonmember = generateSnowflake();
			await Promise.all([
				repo.insertSound({...base, sound_id: own, owner_kind: 'user', owner_id: BigInt(g.plain.userId)}),
				repo.insertSound({...base, sound_id: otherUser, owner_kind: 'user', owner_id: BigInt(g.outsider.userId)}),
				repo.insertSound({...base, sound_id: deleted, state: 'deleted'}),
				repo.insertSound({...base, sound_id: notFavorite}),
				repo.insertSound({...base, sound_id: nonmember, owner_id: BigInt(absent.guild.id)}),
			]);
			const refs = new SoundboardReferenceRepository();
			for (const soundId of [BigInt(uploaded.id), deleted, nonmember]) {
				await refs.insertFavorite({
					user_id: BigInt(g.plain.userId),
					sound_id: soundId,
					guild_id: soundId === nonmember ? BigInt(absent.guild.id) : BigInt(g.guild.id),
					created_at: new Date(),
				});
			}
			const put = (scope: string, kind: string, id: string) =>
				harness.requestJson({
					path: '/tetatet/soundboard/@me/pins',
					method: 'PUT',
					headers: {authorization: g.plain.token},
					body: {scope, slots: [null, {kind, id}]},
				});
			const scopes = ['dm', g.guild.id, h.guild.id];
			for (const scope of scopes) {
				const cases = [
					{kind: 'personal', id: String(own), stored: 'personal'},
					{kind: 'personal', id: String(otherUser)},
					{kind: 'personal', id: uploaded.id},
					{kind: 'personal', id: String(deleted)},
					{kind: 'community', id: uploaded.id, stored: scope === g.guild.id ? 'community' : undefined},
					{kind: 'community', id: String(own)},
					{kind: 'community', id: String(deleted)},
					{kind: 'community', id: String(nonmember)},
					{kind: 'favorite', id: uploaded.id, stored: scope === g.guild.id ? 'community' : 'favorite'},
					{kind: 'favorite', id: String(notFavorite), stored: scope === g.guild.id ? 'community' : undefined},
					{kind: 'favorite', id: String(own)},
					{kind: 'favorite', id: String(deleted)},
					{kind: 'favorite', id: String(nonmember)},
					{kind: 'default', id: uploaded.id, stored: scope === g.guild.id ? 'community' : undefined},
					{kind: 'trending', id: uploaded.id, stored: scope === g.guild.id ? 'community' : undefined},
					{kind: 'personal', id: String(generateSnowflake())},
				];
				for (const test of cases) {
					const response = await put(scope, test.kind, test.id);
					expect(response.status, JSON.stringify({scope, ...test})).toBe(test.stored ? 200 : 400);
					const body = await response.json();
					if (test.stored) expect(body).toMatchObject({scope, slots: [null, {kind: test.stored, id: test.id}]});
					else expect(body).toMatchObject({code: 'SOUNDBOARD_INVALID_PIN', index: 1});
				}
			}
			const pinned = await put(h.guild.id, 'favorite', uploaded.id);
			expect(pinned.status).toBe(200);
			const policy = await harness.requestJson({
				path: `/tetatet/soundboard/guilds/${g.guild.id}/policy`,
				method: 'PATCH',
				headers: {authorization: g.owner.token},
				body: {allow_external: false},
			});
			expect(policy.status).toBe(200);
			const again = await put(h.guild.id, 'favorite', uploaded.id);
			expect(again.status).toBe(200);
			expect(await again.json()).toMatchObject({slots: [null, {kind: 'favorite', id: uploaded.id}]});
			expect((await refs.getScopePins(BigInt(g.plain.userId), h.guild.id))?.slots).toEqual([
				null,
				{kind: 'favorite', id: uploaded.id},
			]);
		} finally {
			await harness.shutdown();
			resetSoundboardTestServices();
		}
	});
});
