// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {
	acceptInvite,
	createChannelInvite,
	leaveGuild,
	setupTestGuildWithMembers,
} from '@app/api/guild/tests/GuildTestUtils';
import {getGatewayService, setInjectedWorkerService} from '@app/api/middleware/ServiceRegistry';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {RecordingWorkerService} from '@app/api/test/RecordingWorkerService';
import {SoundboardUserUpdateEvent} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {generateSnowflake} from '@fluxer/snowflake/src/Snowflake';
import {afterEach, beforeEach, describe, expect, it, type MockInstance, vi} from 'vitest';
import {SoundboardReferenceRepository} from '../SoundboardReferenceRepository';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {pruneUserReferences, publishUserState} from '../SoundboardUserStateService';
import {setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

let logs: {info: MockInstance; error: MockInstance};

describe('soundboard favorites and settings', () => {
	beforeEach(() => {
		// The API project runs with isolate: false, so vi.mock of the Logger is ignored once another file
		// in the worker has imported it. Spy on the shared test logger instead.
		logs = {info: vi.spyOn(sharedTestLogger, 'info'), error: vi.spyOn(sharedTestLogger, 'error')};
	});
	afterEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
		resetSoundboardTestServices();
	});
	it('writes favorites, pins and volume, publishes revisions, and cleans up on deletion', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, plain, outsider} = await setupSoundboardGuild(harness);
			const uploaded = await uploadGuildSound(harness, owner.token, guild.id);
			const sound = (await uploaded.json()) as {id: string};
			const dispatch = vi.spyOn(getGatewayService(), 'dispatchPresence');
			const repo = new SoundboardRepository();
			const base = (await repo.getSound(BigInt(sound.id)))!;
			const personal = generateSnowflake();
			const deleted = generateSnowflake();
			await repo.insertSound({...base, sound_id: personal, owner_kind: 'user', owner_id: BigInt(plain.userId)});
			await repo.insertSound({...base, sound_id: deleted, state: 'deleted'});
			const request = (path: string, method: string, body?: object, token = plain.token) =>
				harness.requestJson({path, method, headers: {authorization: token}, ...(body ? {body} : {})});
			const root = '/tetatet/soundboard/@me';
			const initial = (await (await request(root, 'GET')).json()) as {epoch: string; revision: number};
			expect(initial).toMatchObject({epoch: '', revision: 0});
			expect((await request(`${root}/favorites/${sound.id}`, 'PUT', undefined, outsider.token)).status).toBe(404);
			for (const id of [personal, deleted, generateSnowflake()]) {
				const response = await request(`${root}/favorites/${id}`, 'PUT');
				expect(response.status).toBe(404);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_SOUND'});
			}
			const added = await request(`${root}/favorites/${sound.id}`, 'PUT');
			expect(added.status).toBe(200);
			const state = (await added.json()) as {
				epoch: string;
				revision: number;
				favorites: Array<{id: string; url?: string}>;
			};
			expect(state.epoch).toBeTruthy();
			expect(state.revision).toBe(1);
			expect(state.favorites[0]).toMatchObject({id: sound.id});
			expect(state.favorites[0].url).toBeUndefined();
			expect(dispatch).toHaveBeenCalledTimes(1);
			const event = dispatch.mock.calls[0][0];
			expect(event.event).toBe('SOUNDBOARD_USER_UPDATE');
			expect(SoundboardUserUpdateEvent.parse(event.data)).toMatchObject({
				epoch: state.epoch,
				revision: 1,
				favorites: [{id: sound.id}],
			});
			expect((await request(`${root}/favorites/${sound.id}`, 'PUT')).status).toBe(200);
			expect(dispatch).toHaveBeenCalledTimes(1);
			expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(1);
			const me = (await (await request(root, 'GET')).json()) as {favorites: Array<{url?: string}>};
			const url = `http://test${me.favorites[0].url!.slice(me.favorites[0].url!.indexOf('/tetatet-soundboard/'))}`;
			const options = {secret: Config.mediaProxy.secretKey, nowSeconds: Math.floor(Date.now() / 1000)};
			expect(verifySoundboardUrl(url, options)?.userId).toBe(plain.userId);
			const forged = new URL(url);
			forged.searchParams.set('u', outsider.userId);
			expect(verifySoundboardUrl(forged.toString(), options)).toBeNull();
			expect(
				(await request(`${root}/pins`, 'PUT', {scope: 'dm', slots: [{kind: 'favorite', id: sound.id}, null]})).status,
			).toBe(200);
			expect((await request(`${root}/settings`, 'PATCH', {volume: 150})).status).toBe(200);
			for (const volume of [0, 200, 150])
				expect((await request(`${root}/settings`, 'PATCH', {volume})).status).toBe(200);
			for (const volume of [201, 1.5]) expect((await request(`${root}/settings`, 'PATCH', {volume})).status).toBe(400);
			expect(
				(await request(`${root}/pins`, 'PUT', {scope: 'dm', slots: [{kind: 'default', id: sound.id}]})).status,
			).toBe(400);
			const beforeDelete = dispatch.mock.calls.length;
			expect((await request(`${root}/favorites/${sound.id}`, 'DELETE')).status).toBe(200);
			expect(dispatch).toHaveBeenCalledTimes(beforeDelete + 1);
			expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(0);
			expect((await request(`${root}/favorites/${sound.id}`, 'DELETE')).status).toBe(200);
			expect(dispatch).toHaveBeenCalledTimes(beforeDelete + 1);
			expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(0);
			await request(`${root}/favorites/${sound.id}`, 'PUT');
			const deletions = await Promise.all([
				request(`${root}/favorites/${sound.id}`, 'DELETE'),
				request(`${root}/favorites/${sound.id}`, 'DELETE'),
			]);
			expect(deletions.map((response) => response.status)).toEqual([200, 200]);
			const settings = await new SoundboardReferenceRepository().getUserSettings(BigInt(plain.userId));
			expect(settings).toMatchObject({legacyPins: [], volume: 150});
			expect((await new SoundboardReferenceRepository().getScopePins(BigInt(plain.userId), 'dm'))?.slots).toEqual([
				null,
				null,
			]);
			expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(0);
			deps.kv.deleteUserRevisionForTesting(plain.userId);
			expect(await (await request(root, 'GET')).json()).toMatchObject({epoch: '', revision: 0});
			const afterLoss = await request(`${root}/favorites/${sound.id}`, 'PUT');
			expect(afterLoss.status).toBe(200);
			const newEpoch = (await afterLoss.json()) as {epoch: string; revision: number};
			expect(newEpoch.epoch).not.toBe(state.epoch);
			expect(newEpoch.revision).toBe(1);
			expect(
				(await request(`/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`, 'DELETE', undefined, owner.token))
					.status,
			).toBe(204);
			expect(await new SoundboardReferenceRepository().getFavorite(BigInt(plain.userId), BigInt(sound.id))).toBeNull();
		} finally {
			await harness.shutdown();
		}
	});
	it('enforces the quota under concurrent favorite writes', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const uploaded = await uploadGuildSound(harness, owner.token, guild.id);
			const {id} = (await uploaded.json()) as {id: string};
			const repo = new SoundboardRepository();
			const template = (await repo.getSound(BigInt(id)))!;
			const second = await setupSoundboardGuild(harness);
			const invite = await createChannelInvite(harness, second.owner.token, second.guild.system_channel_id!);
			await acceptInvite(harness, plain.token, invite.code);
			const ids = Array.from({length: 102}, () => generateSnowflake());
			await Promise.all(
				ids.map((sound_id, i) =>
					repo.insertSound({...template, sound_id, owner_id: BigInt(i === 0 ? second.guild.id : guild.id)}),
				),
			);
			const responses = await Promise.all(
				ids.slice(0, 101).map((soundId) =>
					harness.requestJson({
						path: `/tetatet/soundboard/@me/favorites/${soundId}`,
						method: 'PUT',
						headers: {authorization: plain.token},
					}),
				),
			);
			expect(responses.filter((response) => response.status === 200)).toHaveLength(100);
			expect(responses.filter((response) => response.status === 400)).toHaveLength(1);
			expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(100);
			expect(await new SoundboardReferenceRepository().countFavorites(BigInt(plain.userId))).toBe(100);
			const winner = ids[responses.findIndex((response, i) => i > 0 && response.status === 200)];
			const loser = ids[responses.findIndex((response) => response.status === 400)];
			const deletion = await harness.requestJson({
				path: `/tetatet/soundboard/guilds/${guild.id}/sounds/${winner}`,
				method: 'DELETE',
				headers: {authorization: owner.token},
			});
			if (winner !== ids[0]) {
				expect(deletion.status).toBe(204);
				expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(99);
				expect(
					(
						await harness.requestJson({
							path: `/tetatet/soundboard/@me/favorites/${ids[101]}`,
							method: 'PUT',
							headers: {authorization: plain.token},
						})
					).status,
				).toBe(200);
			}
			// Ensure a favorite from Z is present before membership is removed.
			if (!(await new SoundboardReferenceRepository().getFavorite(BigInt(plain.userId), ids[0]))) {
				const another = ids.find((id, i) => i > 0 && id !== loser && id !== winner)!;
				await harness.requestJson({
					path: `/tetatet/soundboard/@me/favorites/${another}`,
					method: 'DELETE',
					headers: {authorization: plain.token},
				});
				await harness.requestJson({
					path: `/tetatet/soundboard/@me/favorites/${ids[0]}`,
					method: 'PUT',
					headers: {authorization: plain.token},
				});
			}
			await leaveGuild(harness, plain.token, second.guild.id);
			const locks = vi.spyOn(deps.kv, 'withLock');
			const retried = await harness.requestJson({
				path: `/tetatet/soundboard/@me/favorites/${loser}`,
				method: 'PUT',
				headers: {authorization: plain.token},
			});
			expect(retried.status).toBe(200);
			const keys = locks.mock.calls.map(([key]) => key);
			const target = `sb:fav:${plain.userId}:${loser}`;
			const stale = `sb:fav:${plain.userId}:${ids[0]}`;
			expect(keys.indexOf(target)).toBeLessThan(keys.indexOf(stale));
			expect(keys.lastIndexOf(target)).toBeGreaterThan(keys.indexOf(stale));
			expect(await deps.kv.getQuota(`fav:${plain.userId}`)).toBe(100);
		} finally {
			await harness.shutdown();
		}
	});
	it('queues a retry when dispatch fails and returns the stored state', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const worker = new RecordingWorkerService();
			setInjectedWorkerService(worker);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			vi.spyOn(getGatewayService(), 'dispatchPresence').mockRejectedValue(new Error('offline'));
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/@me/favorites/${id}`,
				method: 'PUT',
				headers: {authorization: plain.token},
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({revision: 1, favorites: [{id}]});
			expect(worker.byTask('tetatetPublishSoundboardUserState')).toEqual([
				{taskType: 'tetatetPublishSoundboardUserState', payload: {user_id: plain.userId}, options: {skipLedger: true}},
			]);
		} finally {
			setInjectedWorkerService(undefined);
			await harness.shutdown();
		}
	});
	it('cleans at most fifty favoriters on deletion and leaves the rest for prune', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, members: accounts} = await setupTestGuildWithMembers(harness, 60);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const refs = new SoundboardReferenceRepository();
			const users = accounts.map((account) => BigInt(account.userId));
			for (const user_id of users) {
				await refs.insertFavorite({user_id, sound_id: BigInt(id), guild_id: BigInt(guild.id), created_at: new Date()});
				await deps.kv.seedQuota(`fav:${user_id}`, 1);
			}
			const dispatch = vi.spyOn(getGatewayService(), 'dispatchPresence');
			const soundLockAvailable: Array<boolean> = [];
			let checkedSoundLock = false;
			dispatch.mockImplementation(async () => {
				if (checkedSoundLock) return;
				checkedSoundLock = true;
				const result = await deps.kv.withLock(`sb:sound:${id}`, 30, async () => undefined);
				soundLockAvailable.push(result.locked);
			});
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/guilds/${guild.id}/sounds/${id}`,
				method: 'DELETE',
				headers: {authorization: owner.token},
			});
			expect(response.status).toBe(204);
			const remaining = await refs.listFavoritersOfSound(BigInt(id), 60);
			expect(remaining.userIds).toHaveLength(10);
			expect(dispatch).toHaveBeenCalledTimes(50);
			expect(soundLockAvailable).toEqual([true]);
			expect(logs.info).toHaveBeenCalledWith({sound_id: id, more: true}, 'soundboard favorite cleanup deferred');
			for (const userId of remaining.userIds) {
				const account = accounts.find((a) => a.userId === String(userId))!;
				const me = await harness.requestJson({
					path: '/tetatet/soundboard/@me',
					headers: {authorization: account.token},
				});
				expect(await me.json()).toMatchObject({favorites: []});
			}
			for (const userId of remaining.userIds) expect((await pruneUserReferences(userId)).favoritesRemoved).toBe(1);
			expect((await refs.listFavoritersOfSound(BigInt(id), 60)).userIds).toHaveLength(0);
		} finally {
			await harness.shutdown();
		}
	});
	it('orders five revisions and keeps pins and volume in either write order', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {plain} = await setupSoundboardGuild(harness);
			const worker = new RecordingWorkerService();
			setInjectedWorkerService(worker);
			const dispatch = vi.spyOn(getGatewayService(), 'dispatchPresence');
			const headers = {authorization: plain.token};
			for (const [path, method, body] of [
				['pins', 'PUT', {scope: 'dm', slots: [null]}],
				['settings', 'PATCH', {volume: 150}],
				['settings', 'PATCH', {volume: 200}],
				['pins', 'PUT', {scope: 'dm', slots: [null, null]}],
				['settings', 'PATCH', {volume: 0}],
			] as const) {
				expect(
					(await harness.requestJson({path: `/tetatet/soundboard/@me/${path}`, method, headers, body})).status,
				).toBe(200);
			}
			const states = dispatch.mock.calls.map(([event]) => SoundboardUserUpdateEvent.parse(event.data));
			expect(states.map((state) => state.revision)).toEqual([1, 2, 3, 4, 5]);
			const epoch = states[0].epoch;
			expect(epoch).toBeTruthy();
			expect(states.every((state) => state.epoch === epoch)).toBe(true);
			expect(states[1]).toMatchObject({pins: [], volume: 150});
			expect(states[3]).toMatchObject({pins: [], volume: 200});
			expect(await (await harness.requestJson({path: '/tetatet/soundboard/@me', headers})).json()).toMatchObject({
				epoch,
				revision: 5,
				pins: [],
				volume: 0,
			});
			expect(worker.byTask('tetatetPublishSoundboardUserState')).toHaveLength(0);
		} finally {
			setInjectedWorkerService(undefined);
			await harness.shutdown();
		}
	});
	it('queues exactly one retry when the revision bump fails', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const worker = new RecordingWorkerService();
			setInjectedWorkerService(worker);
			vi.spyOn(deps.kv, 'bumpUserRevision').mockRejectedValue(new Error('offline'));
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/@me/favorites/${id}`,
				method: 'PUT',
				headers: {authorization: plain.token},
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({epoch: '', revision: 0, favorites: [{id}]});
			expect(worker.byTask('tetatetPublishSoundboardUserState')).toEqual([
				{taskType: 'tetatetPublishSoundboardUserState', payload: {user_id: plain.userId}, options: {skipLedger: true}},
			]);
			expect(logs.error).toHaveBeenCalledWith(
				expect.objectContaining({user_id: plain.userId, step: 'publish'}),
				'soundboard user state publish failed',
			);
		} finally {
			setInjectedWorkerService(undefined);
			await harness.shutdown();
		}
	});
	it('queues a retry when the publish fence read fails but not when the account is closed', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {plain} = await setupSoundboardGuild(harness);
			const worker = new RecordingWorkerService();
			setInjectedWorkerService(worker);
			const dispatch = vi.spyOn(getGatewayService(), 'dispatchPresence');
			const find = vi.spyOn(getUserRepository(), 'findUnique').mockRejectedValueOnce(new Error('offline'));
			expect(await publishUserState(BigInt(plain.userId))).toBeNull();
			expect(dispatch).not.toHaveBeenCalled();
			expect(worker.byTask('tetatetPublishSoundboardUserState')).toEqual([
				{taskType: 'tetatetPublishSoundboardUserState', payload: {user_id: plain.userId}, options: {skipLedger: true}},
			]);
			find.mockResolvedValueOnce(null);
			expect(await publishUserState(BigInt(plain.userId))).toBeNull();
			expect(worker.byTask('tetatetPublishSoundboardUserState')).toHaveLength(1);
		} finally {
			setInjectedWorkerService(undefined);
			await harness.shutdown();
		}
	});
	it('returns busy for held favorite and pin locks', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			await deps.kv.withLock(`sb:fav:${plain.userId}:${id}`, 10, async () => {
				for (const method of ['PUT', 'DELETE']) {
					const response = await harness.requestJson({
						path: `/tetatet/soundboard/@me/favorites/${id}`,
						method,
						headers: {authorization: plain.token},
					});
					expect(response.status).toBe(409);
				}
			});
			await deps.kv.withLock(`sb:pin:${plain.userId}`, 10, async () => {
				const response = await harness.requestJson({
					path: '/tetatet/soundboard/@me/pins',
					method: 'PUT',
					headers: {authorization: plain.token},
					body: {scope: 'dm', slots: []},
				});
				expect(response.status).toBe(409);
			});
		} finally {
			await harness.shutdown();
		}
	});
	it('hides stale favorites and pins without changing their stored rows', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const headers = {authorization: plain.token};
			await harness.requestJson({path: `/tetatet/soundboard/@me/favorites/${id}`, method: 'PUT', headers});
			await harness.requestJson({
				path: '/tetatet/soundboard/@me/pins',
				method: 'PUT',
				headers,
				body: {scope: 'dm', slots: [{kind: 'favorite', id}]},
			});
			await leaveGuild(harness, plain.token, guild.id);
			const me = await harness.requestJson({path: '/tetatet/soundboard/@me', headers});
			expect(await me.json()).toMatchObject({favorites: [], pins: []});
			const refs = new SoundboardReferenceRepository();
			expect(await refs.getFavorite(BigInt(plain.userId), BigInt(id))).not.toBeNull();
			expect((await refs.getScopePins(BigInt(plain.userId), 'dm'))?.slots).toEqual([{kind: 'favorite', id}]);
		} finally {
			await harness.shutdown();
		}
	});
	it('preserves a write when the revision store and retry queue fail', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const worker = new RecordingWorkerService();
			worker.failure = () => new Error('queue offline');
			setInjectedWorkerService(worker);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			vi.spyOn(deps.kv, 'bumpUserRevision').mockRejectedValue(new Error('revision offline'));
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/@me/favorites/${id}`,
				method: 'PUT',
				headers: {authorization: plain.token},
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({epoch: '', revision: 0, favorites: [{id}]});
			expect(await new SoundboardReferenceRepository().getFavorite(BigInt(plain.userId), BigInt(id))).not.toBeNull();
			expect(logs.error).toHaveBeenCalledWith(
				expect.objectContaining({user_id: plain.userId, step: 'queue'}),
				'soundboard user state not delivered',
			);
		} finally {
			setInjectedWorkerService(undefined);
			await harness.shutdown();
		}
	});
	it('validates each pin kind and preserves settings after invalid requests', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {guild, owner, plain, outsider} = await setupSoundboardGuild(harness);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const repo = new SoundboardRepository();
			const base = (await repo.getSound(BigInt(id)))!;
			const personalId = generateSnowflake(),
				otherId = generateSnowflake(),
				defaultId = generateSnowflake(),
				trendingId = generateSnowflake(),
				foreignId = generateSnowflake();
			await Promise.all([
				repo.insertSound({...base, sound_id: personalId, owner_kind: 'user', owner_id: BigInt(plain.userId)}),
				repo.insertSound({...base, sound_id: otherId, owner_kind: 'user', owner_id: BigInt(outsider.userId)}),
				repo.insertSound({...base, sound_id: defaultId, is_default: true}),
				repo.insertSound({...base, sound_id: trendingId}),
				repo.insertSound({...base, sound_id: foreignId, owner_id: generateSnowflake(), is_default: true}),
			]);
			const extraIds = Array.from({length: 4}, () => generateSnowflake());
			await Promise.all(extraIds.map((sound_id) => repo.insertSound({...base, sound_id})));
			const headers = {authorization: plain.token};
			await harness.requestJson({path: `/tetatet/soundboard/@me/favorites/${id}`, method: 'PUT', headers});
			const path = '/tetatet/soundboard/@me/pins';
			const put = (slots: Array<{kind: string; id: string} | null>) =>
				harness.requestJson({path, method: 'PUT', headers, body: {scope: guild.id, slots}});
			const slots = [
				{kind: 'personal', id: String(personalId)},
				null,
				{kind: 'favorite', id},
				{kind: 'default', id: String(defaultId)},
				{kind: 'trending', id: String(trendingId)},
				...extraIds.map((id) => ({kind: 'trending', id: String(id)})),
				null,
			];
			expect((await put(slots)).status).toBe(200);
			for (const ref of [
				{kind: 'personal', id: String(otherId)},
				{kind: 'default', id: String(foreignId)},
				{kind: 'community', id: String(foreignId)},
				{kind: 'favorite', id: String(foreignId)},
				{kind: 'favorite', id: String(otherId)},
			]) {
				const response = await put([null, ref]);
				expect(response.status).toBe(400);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_INVALID_PIN', index: 1});
			}
			expect((await put(Array.from({length: 11}, () => null))).status).toBe(400);
			expect((await put([slots[0], slots[0]])).status).toBe(400);
			expect((await new SoundboardReferenceRepository().getScopePins(BigInt(plain.userId), guild.id))?.slots).toEqual(
				slots.map((p) =>
					p && (p.kind === 'default' || p.kind === 'trending' || p.kind === 'favorite') ? {...p, kind: 'community'} : p,
				),
			);
		} finally {
			await harness.shutdown();
		}
	});
	it('accepts legacy pin kinds as community', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const {guild, owner, plain} = await setupSoundboardGuild(harness);
			const {id} = (await (await uploadGuildSound(harness, owner.token, guild.id)).json()) as {id: string};
			const repo = new SoundboardRepository();
			const base = (await repo.getSound(BigInt(id)))!;
			const defaultId = generateSnowflake();
			await repo.insertSound({...base, sound_id: defaultId, is_default: true});
			const headers = {authorization: plain.token};
			const put = (slots: Array<{kind: string; id: string} | null>) =>
				harness.requestJson({
					path: '/tetatet/soundboard/@me/pins',
					method: 'PUT',
					headers,
					body: {scope: guild.id, slots},
				});
			const pinned = {kind: 'default', id: String(defaultId)};
			expect((await put([pinned])).status).toBe(200);
			await repo.updateSound({...base, sound_id: defaultId, is_default: false});
			const other = {kind: 'trending', id};
			expect((await put([pinned, other])).status).toBe(200);
			expect((await put([other, pinned])).status).toBe(200);
			const me = await harness.requestJson({path: '/tetatet/soundboard/@me', headers});
			expect(await me.json()).toMatchObject({pins: []});
			expect((await put([other])).status).toBe(200);
			const response = await put([other, pinned]);
			expect(response.status).toBe(200);
		} finally {
			await harness.shutdown();
		}
	});
	it('shares the mutate IP limit across accounts and rejects all routes when disabled', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		const previous = Config.dev.disableRateLimits;
		try {
			const deps = await installSoundboardTestServices(harness);
			const {owner, plain, creator} = await setupSoundboardGuild(harness);
			const accounts = [owner, plain, creator];
			Config.dev.disableRateLimits = false;
			for (let i = 0; i <= 60; i++) {
				const response = await harness.requestJson({
					path: '/tetatet/soundboard/@me/pins',
					method: 'PUT',
					headers: {authorization: accounts[i % 3].token},
					body: {scope: 'dm', slots: []},
				});
				expect(response.status).toBe(i === 60 ? 429 : 200);
			}
			await deps.resetFlag();
			for (const [method, path, body] of [
				['PUT', '/tetatet/soundboard/@me/favorites/123', undefined],
				['DELETE', '/tetatet/soundboard/@me/favorites/123', undefined],
				['PUT', '/tetatet/soundboard/@me/pins', {scope: 'dm', slots: []}],
				['PATCH', '/tetatet/soundboard/@me/settings', {volume: 100}],
			] as const) {
				const response = await harness.requestJson({method, path, body, headers: {authorization: plain.token}});
				expect(response.status).toBe(404);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
			}
		} finally {
			Config.dev.disableRateLimits = previous;
			await harness.shutdown();
		}
	}, 30000);
});
