// SPDX-License-Identifier: AGPL-3.0-or-later

import {createUserID} from '@app/api/BrandedTypes';
import {fetchOne} from '@app/api/database/CassandraQueryExecution';
import {acceptInvite, createChannelInvite, leaveGuild} from '@app/api/guild/tests/GuildTestUtils';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getGuildRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {SoundboardReferenceRepository} from '@app/api/tetatet/soundboard/SoundboardReferenceRepository';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {registerSoundboardRoutes} from '@app/api/tetatet/soundboard/SoundboardRoutes';
import {setSoundboardDepsForTesting} from '@app/api/tetatet/soundboard/SoundboardServices';
import {TetatetSoundboardUser} from '@app/api/tetatet/soundboard/SoundboardTables';
import {deleteSoundboardUserData} from '@app/api/tetatet/soundboard/SoundboardUserStateService';
import {InMemorySoundboardKvStore} from '@app/api/tetatet/soundboard/testing/InMemorySoundboardKvStore';
import {setupSoundboardGuild, uploadGuildSound} from '@app/api/tetatet/soundboard/testing/SoundboardGuildFixtures';
import {
	installSoundboardTestServices,
	resetSoundboardTestServices,
} from '@app/api/tetatet/soundboard/testing/SoundboardTestServices';
import {processUserDeletion} from '@app/api/user/services/UserDeletionService';
import {runPruneSoundboardReferences} from '@app/api/worker/tasks/tetatet/PruneSoundboardReferences';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {validateLaneCompleteness} from '@app/api/worker/WorkerLaneConfig';
import {workerTasks} from '@app/api/worker/WorkerTaskRegistry';
import {generateSnowflake} from '@fluxer/snowflake/src/Snowflake';
import {afterEach, describe, expect, it, vi} from 'vitest';

afterEach(() => {
	vi.restoreAllMocks();
	clearWorkerDependencies();
	resetSoundboardTestServices();
});

describe('soundboard reference prune', () => {
	it('prunes stale favorites and pins, releases quota, and publishes once', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const sound = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const second = await setupSoundboardGuild(harness);
			const invite = await createChannelInvite(harness, second.owner.token, second.guild.system_channel_id!);
			await acceptInvite(harness, plain.token, invite.code);
			const live = (await (await uploadGuildSound(harness, second.owner.token, second.guild.id)).json()) as {
				id: string;
			};
			const sounds = new SoundboardRepository();
			const template = (await sounds.getSound(BigInt(sound.id)))!;
			const personal = generateSnowflake();
			await sounds.insertSound({...template, sound_id: personal, owner_kind: 'user', owner_id: BigInt(plain.userId)});
			const request = (path: string, method: string, body?: object) =>
				harness.requestJson({path, method, headers: {authorization: plain.token}, ...(body ? {body} : {})});
			expect((await request(`/tetatet/soundboard/@me/favorites/${sound.id}`, 'PUT')).status).toBe(200);
			expect((await request(`/tetatet/soundboard/@me/favorites/${live.id}`, 'PUT')).status).toBe(200);
			const slots = [
				{kind: 'favorite', id: sound.id},
				{kind: 'favorite', id: live.id},
				{kind: 'personal', id: String(personal)},
			];
			expect((await request('/tetatet/soundboard/@me/pins', 'PUT', {scope: 'dm', slots})).status).toBe(200);
			expect(
				(
					await request('/tetatet/soundboard/@me/pins', 'PUT', {
						scope: guild.id,
						slots: [{kind: 'community', id: sound.id}],
					})
				).status,
			).toBe(200);
			const refsBefore = new SoundboardReferenceRepository();
			const dmVersion = (await refsBefore.getScopePins(BigInt(plain.userId), 'dm'))!.version;
			const guildVersion = (await refsBefore.getScopePins(BigInt(plain.userId), guild.id))!.version;
			await leaveGuild(harness, plain.token, guild.id);
			const info = vi.spyOn(sharedTestLogger, 'info');
			const dispatch = vi.spyOn(getGatewayService(), 'dispatchPresence');
			const refs = new SoundboardReferenceRepository();
			await runPruneSoundboardReferences();
			expect(await refs.getFavorite(BigInt(plain.userId), BigInt(sound.id))).toBeNull();
			expect((await refs.listFavoritersOfSound(BigInt(sound.id), 50)).userIds).toEqual([]);
			expect(await refs.getFavorite(BigInt(plain.userId), BigInt(live.id))).not.toBeNull();
			expect((await refs.listFavoritersOfSound(BigInt(live.id), 50)).userIds).toContain(BigInt(plain.userId));
			expect((await refs.getScopePins(BigInt(plain.userId), 'dm'))?.slots).toEqual([null, slots[1], slots[2]]);
			expect((await refs.getScopePins(BigInt(plain.userId), 'dm'))!.version).toBeGreaterThan(dmVersion);
			expect(await refs.getScopePins(BigInt(plain.userId), guild.id)).toBeNull();
			expect(info).toHaveBeenCalledWith(
				expect.objectContaining({pinsCleared: 1, pinScopesRemoved: 1}),
				'Pruned soundboard references',
			);
			expect(dispatch).toHaveBeenCalledTimes(1);
			expect(dispatch.mock.calls[0][0]).toMatchObject({
				userId: BigInt(plain.userId),
				event: 'SOUNDBOARD_USER_UPDATE',
				data: {pins: [], favorites: [{id: live.id}]},
			});
			const rejoinInvite = await createChannelInvite(harness, owner.token, guild.system_channel_id!);
			await acceptInvite(harness, plain.token, rejoinInvite.code);
			deps.setNow(guildVersion + 1);
			const rejoined = await request('/tetatet/soundboard/@me/pins', 'PUT', {scope: guild.id, slots: []});
			expect(rejoined.status).toBe(200);
			expect(((await rejoined.json()) as {pin_version: number}).pin_version).toBeGreaterThan(guildVersion);
			expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(1);
			dispatch.mockClear();
			await runPruneSoundboardReferences();
			expect(dispatch).not.toHaveBeenCalled();
		} finally {
			await harness.shutdown();
		}
	});

	it('visits settings-only users and skips busy locks while retaining other work', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
			const {plain, outsider} = await setupSoundboardGuild(harness);
			const refs = new SoundboardReferenceRepository();
			const id = BigInt(plain.userId),
				other = BigInt(outsider.userId),
				sound = generateSnowflake();
			await refs.insertFavorite({user_id: id, sound_id: sound, guild_id: 1n, created_at: new Date()});
			await deps.kv.seedQuota(`fav:${id}`, 1);
			await refs.putScopePins(id, 'dm', [{kind: 'favorite', id: String(sound)}], 0, new Date());
			await refs.putScopePins(other, 'dm', [{kind: 'personal', id: String(sound)}], 0, new Date());
			const info = vi.spyOn(sharedTestLogger, 'info');
			await deps.kv.withLock(`sb:pin:${id}`, 10, async () => {
				await runPruneSoundboardReferences();
			});
			expect(await refs.countFavorites(id)).toBe(0);
			expect((await refs.getScopePins(id, 'dm'))?.slots).toHaveLength(1);
			expect((await refs.getScopePins(other, 'dm'))?.slots).toEqual([null]);
			expect(info).toHaveBeenCalledWith(
				expect.objectContaining({skipped: 1, favoritesRemoved: 1, pinsCleared: 1}),
				'Pruned soundboard references',
			);
			await refs.insertFavorite({user_id: id, sound_id: sound, guild_id: 1n, created_at: new Date()});
			await deps.kv.withLock(`sb:fav:${id}:${sound}`, 10, async () => {
				await runPruneSoundboardReferences();
			});
			expect(await refs.countFavorites(id)).toBe(1);
			await runPruneSoundboardReferences();
			expect(await refs.countFavorites(id)).toBe(0);
		} finally {
			await harness.shutdown();
		}
	});

	it('keeps a favorite added while the prune holds the pin lock', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const sound = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const refs = new SoundboardReferenceRepository();
			await refs.putScopePins(BigInt(plain.userId), 'dm', [], 0, new Date());
			let entered!: () => void;
			let resume!: () => void;
			const locked = new Promise<void>((resolve) => {
				entered = resolve;
			});
			const paused = new Promise<void>((resolve) => {
				resume = resolve;
			});
			const original = SoundboardReferenceRepository.prototype.listScopePins;
			vi.spyOn(SoundboardReferenceRepository.prototype, 'listScopePins').mockImplementationOnce(async (userId) => {
				entered();
				await paused;
				return original.call(refs, userId);
			});
			const prune = runPruneSoundboardReferences();
			try {
				await locked;
				const response = await harness.requestJson({
					path: `/tetatet/soundboard/@me/favorites/${sound.id}`,
					method: 'PUT',
					headers: {authorization: plain.token},
				});
				expect(response.status).toBe(200);
			} finally {
				resume();
				await prune;
			}
			expect(await refs.getFavorite(BigInt(plain.userId), BigInt(sound.id))).not.toBeNull();
			expect((await refs.listFavoritersOfSound(BigInt(sound.id), 50)).userIds).toContain(BigInt(plain.userId));
		} finally {
			await harness.shutdown();
		}
	});

	it('removes blocks of deleted and missing sounds and deleted guilds', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
			const {guild, owner} = await setupSoundboardGuild(harness);
			const uploaded = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const sounds = new SoundboardRepository(),
				refs = new SoundboardReferenceRepository();
			const live = (await sounds.getSound(BigInt(uploaded.id)))!;
			const deleted = generateSnowflake(),
				missing = generateSnowflake(),
				goneGuild = generateSnowflake();
			await sounds.insertSound({...live, sound_id: deleted, state: 'deleted'});
			for (const [g, s] of [
				[BigInt(guild.id), live.sound_id],
				[BigInt(guild.id), deleted],
				[BigInt(guild.id), missing],
				[goneGuild, live.sound_id],
			])
				await refs.upsertBlock({
					guild_id: g,
					sound_id: s,
					owner_id: live.owner_id,
					name: 'sound',
					blocked_by: BigInt(owner.userId),
					created_at: new Date(),
				});
			await runPruneSoundboardReferences();
			expect((await refs.listBlocks(BigInt(guild.id))).map((b) => b.sound_id)).toEqual([live.sound_id]);
			expect(await refs.listBlocks(goneGuild)).toEqual([]);
		} finally {
			await harness.shutdown();
		}
	});

	it('scans 1500 favorite users', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
			const refs = new SoundboardReferenceRepository();
			for (let i = 1; i <= 1500; i++)
				await refs.insertFavorite({user_id: BigInt(i), sound_id: 1n, guild_id: 1n, created_at: new Date()});
			vi.spyOn(getUserRepository(), 'getUserGuildIds').mockResolvedValue([]);
			const info = vi.spyOn(sharedTestLogger, 'info');
			await runPruneSoundboardReferences();
			expect(await refs.listReferenceUserIds()).toEqual([]);
			expect(info).toHaveBeenCalledWith(
				expect.objectContaining({users: 1500, favoritesRemoved: 1500, errors: 0}),
				'Pruned soundboard references',
			);
		} finally {
			await harness.shutdown();
		}
	}, 30000);

	it('finds work after KV loss and continues after an item failure', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
			const refs = new SoundboardReferenceRepository();
			for (const id of [1n, 2n]) {
				await refs.insertFavorite({user_id: id, sound_id: 3n, guild_id: 4n, created_at: new Date()});
			}
			await refs.putScopePins(2n, 'dm', [{kind: 'personal', id: '3'}], 0, new Date());
			await refs.upsertBlock({
				guild_id: 4n,
				sound_id: 3n,
				owner_id: 4n,
				name: 'x',
				blocked_by: 1n,
				created_at: new Date(),
			});
			setSoundboardDepsForTesting({kv: new InMemorySoundboardKvStore()});
			vi.spyOn(getUserRepository(), 'findUnique').mockResolvedValue({flags: 0n, deletionStartedAt: null} as never);
			vi.spyOn(getUserRepository(), 'getUserGuildIds')
				.mockRejectedValueOnce(new Error('item failure'))
				.mockResolvedValue([]);
			const info = vi.spyOn(sharedTestLogger, 'info');
			await runPruneSoundboardReferences();
			expect(await refs.countFavorites(1n)).toBe(1);
			expect(await refs.countFavorites(2n)).toBe(0);
			expect((await refs.getScopePins(2n, 'dm'))?.slots).toEqual([null]);
			expect(await refs.listBlocks(4n)).toEqual([]);
			expect(info).toHaveBeenCalledWith(expect.objectContaining({errors: 1}), 'Pruned soundboard references');
			await runPruneSoundboardReferences();
			expect(await refs.countFavorites(1n)).toBe(0);
			vi.spyOn(SoundboardReferenceRepository.prototype, 'listReferenceUserIds').mockRejectedValueOnce(
				new Error('scan failure'),
			);
			await expect(runPruneSoundboardReferences()).rejects.toThrow('scan failure');
		} finally {
			await harness.shutdown();
		}
	});

	it('deletes only the requested user data and registers the worker', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const refs = new SoundboardReferenceRepository();
			for (const id of [1n, 2n]) {
				await refs.insertFavorite({user_id: id, sound_id: 3n, guild_id: 4n, created_at: new Date()});
				await refs.putScopePins(id, 'dm', [{kind: 'favorite', id: '3'}], 0, new Date());
				await refs.patchVolume(id, 150, new Date());
			}
			await deleteSoundboardUserData(1n);
			await deleteSoundboardUserData(1n);
			expect(await refs.listFavorites(1n)).toEqual([]);
			expect((await refs.listFavoritersOfSound(3n, 50)).userIds).toEqual([2n]);
			expect(await refs.getUserSettings(1n)).toMatchObject({legacyPins: [], volume: 100});
			expect((await refs.getUserSettings(2n)).volume).toBe(150);
			expect(() => validateLaneCompleteness(workerTasks)).not.toThrow();
		} finally {
			await harness.shutdown();
		}
	});

	it('awaits soundboard cleanup during account deletion', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const refs = new SoundboardReferenceRepository();
			await refs.insertFavorite({user_id: 1n, sound_id: 3n, guild_id: 4n, created_at: new Date()});
			await refs.putScopePins(1n, 'dm', [{kind: 'favorite', id: '3'}], 0, new Date());
			await refs.patchVolume(1n, 150, new Date());
			await refs.insertFavorite({user_id: 2n, sound_id: 3n, guild_id: 4n, created_at: new Date()});
			await refs.putScopePins(2n, 'dm', [{kind: 'favorite', id: '3'}], 0, new Date());
			await refs.patchVolume(2n, 150, new Date());
			const date = new Date(0);
			const user = {
				pendingDeletionAt: date,
				deletionStartedAt: date,
				traits: new Set(),
				avatarHash: null,
				bannerHash: null,
				toRow: () => ({}),
			};
			const completeDeletion = vi.fn();
			const noop = async () => {};
			const userRepository = new Proxy(
				{
					findUnique: async () => user,
					startDeletion: async () => user,
					getUserGuildIds: async () => [],
					listPrivateChannels: async () => [],
					listAuthSessions: async () => [],
					findUniqueAssert: async () => user,
					anonymizeForDeletion: async () => user,
					completeDeletion,
				},
				{get: (target, key) => Reflect.get(target, key) ?? noop},
			);
			const deps = {
				userRepository,
				storeEntitlementService: {stopBillingForDeletedUser: async () => {}},
				connectionRepository: {sealAndDeleteForUser: async () => {}},
				channelRepository: {messages: {listMessagesByAuthor: async () => []}},
				favoriteMemeRepository: {findByUserId: async () => [], deleteAllByUserId: async () => {}},
				oauth2TokenRepository: {deleteAllAccessTokensForUser: noop, deleteAllRefreshTokensForUser: noop},
				applicationRepository: {listApplicationsByOwner: async () => []},
				guildRepository: {deleteAllBansForUser: noop},
				gatewayService: {terminateSessions: noop},
				userCacheService: {setUserPartialResponseFromUser: noop},
				operatorPassServices: {
					repository: {listOffersByUser: async () => [], listUnitsByHolder: async () => [], deleteOperatorPass: noop},
					wallService: {forgetForDeletion: noop},
				},
			} as unknown as Parameters<typeof processUserDeletion>[3];
			await processUserDeletion(createUserID(1n), date, 0, deps);
			expect(completeDeletion).toHaveBeenCalledOnce();
			expect(await refs.listFavorites(1n)).toEqual([]);
			expect((await refs.listFavoritersOfSound(3n, 50)).userIds).toEqual([2n]);
			expect(await refs.getUserSettings(1n)).toMatchObject({legacyPins: [], volume: 100});
			const query = TetatetSoundboardUser.select({where: TetatetSoundboardUser.where.eq('user_id'), limit: 1});
			expect(await fetchOne(query.bind({user_id: 1n}))).toBeNull();
			expect(await refs.getFavorite(2n, 3n)).not.toBeNull();
			expect(await refs.getUserSettings(2n)).toMatchObject({legacyPins: [], volume: 150});
			expect((await refs.getScopePins(2n, 'dm'))?.slots).toEqual([{kind: 'favorite', id: '3'}]);
			await deleteSoundboardUserData(1n);
			expect(await refs.listFavorites(1n)).toEqual([]);
			expect((await refs.listFavoritersOfSound(3n, 50)).userIds).toEqual([2n]);
			expect(await fetchOne(query.bind({user_id: 1n}))).toBeNull();
			expect(await refs.getUserSettings(2n)).toMatchObject({legacyPins: [], volume: 150});
			expect((await refs.getScopePins(2n, 'dm'))?.slots).toEqual([{kind: 'favorite', id: '3'}]);
		} finally {
			await harness.shutdown();
		}
	});
});
