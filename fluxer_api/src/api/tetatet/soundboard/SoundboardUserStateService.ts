// SPDX-License-Identifier: AGPL-3.0-or-later
import {randomUUID} from 'node:crypto';
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getGatewayService, getWorkerService} from '@app/api/middleware/ServiceRegistry';
import {getGuildRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {
	SOUNDBOARD_DELETE_FAVORITE_CLEANUP_LIMIT,
	SOUNDBOARD_MAX_FAVORITES,
	SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS,
	SoundboardErrorCodes,
	SoundboardGatewayEvents,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundRef, SoundboardUserState} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardError} from './SoundboardErrors';
import {assertSoundboardEnabled} from './SoundboardFlag';
import {checkSoundboardIpLimit} from './SoundboardIpLimits';
import {favoriteLockKey, pinLockKey} from './SoundboardKeys';
import {favoritesQuotaScope, reserveQuotaSlot} from './SoundboardQuotaScopes';
import {SoundboardReferenceRepository} from './SoundboardReferenceRepository';
import {isFavoriteStale, isPinStale} from './SoundboardReferences';
import {SoundboardRepository} from './SoundboardRepository';
import {toSoundEntry} from './SoundboardSerializers';
import {getSoundboardDeps} from './SoundboardServices';
import type {TetatetSoundRow} from './SoundboardTables';
import {mintSoundboardUrl} from './SoundboardUrlSigner';

const refs = new SoundboardReferenceRepository();
const sounds = new SoundboardRepository();
const ttl = SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS;
const members = async (id: bigint) =>
	new Set((await getUserRepository().getUserGuildIds(createUserID(id))).map(String));
const favKey = (user: bigint, sound: bigint) => favoriteLockKey(String(user), String(sound));
const pinKey = (user: bigint) => pinLockKey(String(user));
export async function lockSoundboardReference<T>(key: string, fn: () => Promise<T>): Promise<T> {
	for (let i = 0; i < 50; i++) {
		const result = await getSoundboardDeps().kv.withLock(key, ttl, fn);
		if (result.locked) return result.value;
		if (i < 49) await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new SoundboardError(SoundboardErrorCodes.STATE_BUSY, 409);
}
export interface SoundboardUserStateSnapshot {
	epoch: string;
	revision: number;
	favorites: Array<TetatetSoundRow>;
	pins: Array<SoundboardSoundRef | null>;
	volume: number;
}
export async function loadUserState(userId: bigint): Promise<SoundboardUserStateSnapshot> {
	const revision = await getSoundboardDeps().kv.getUserRevision(String(userId));
	const [rows, guilds, settings] = await Promise.all([
		refs.listFavorites(userId),
		members(userId),
		refs.getUserSettings(userId),
	]);
	const entries = await Promise.all(
		rows.map(async (row) => [String(row.sound_id), await sounds.getSound(row.sound_id)] as const),
	);
	const byId = new Map(entries);
	const favorites = rows
		.map((r) => byId.get(String(r.sound_id)) ?? null)
		.filter((s): s is TetatetSoundRow => !isFavoriteStale({sound: s, memberGuildIds: guilds}));
	const pins: Array<SoundboardSoundRef | null> = [];
	return {...revision, favorites, pins, volume: settings.volume};
}
export function toUserState(
	snapshot: SoundboardUserStateSnapshot,
	opts: {mintForUserId?: bigint},
): SoundboardUserState {
	return {
		...snapshot,
		favorites: snapshot.favorites.map((row) =>
			toSoundEntry(
				row,
				opts.mintForUserId === undefined
					? undefined
					: mintSoundboardUrl({
							soundId: String(row.sound_id),
							hash: row.hash,
							userId: String(opts.mintForUserId),
							nowMs: getSoundboardDeps().now(),
						}),
			),
		),
	};
}
export async function publishUserStateOrThrow(
	userId: bigint,
	fence: {assertFresh(): void},
): Promise<SoundboardUserState> {
	fence.assertFresh();
	await getSoundboardDeps().kv.bumpUserRevision(String(userId), randomUUID());
	const state = toUserState(await loadUserState(userId), {});
	await getGatewayService().dispatchPresence({
		userId: createUserID(userId),
		event: SoundboardGatewayEvents.USER_UPDATE,
		data: state,
	});
	return state;
}
export async function publishUserState(userId: bigint): Promise<SoundboardUserState | null> {
	const {openAccountWriteFence, settleIfAccountClosed} = await import('./SoundboardAccountDeletion');
	let fence: Awaited<ReturnType<typeof openAccountWriteFence>> | null = null;
	let fenceError: unknown = null;
	try {
		fence = await openAccountWriteFence(userId);
	} catch (error) {
		if (error instanceof SoundboardError && error.code === SoundboardErrorCodes.DISABLED) {
			try {
				await settleIfAccountClosed(userId);
			} catch (settleError) {
				Logger.error({error: settleError, user_id: String(userId)}, 'soundboard user state settle failed');
			}
			return null;
		}
		fenceError = error;
	}
	try {
		if (fence === null) throw fenceError;
		return await publishUserStateOrThrow(userId, fence);
	} catch (error) {
		Logger.error({error, user_id: String(userId), step: 'publish'}, 'soundboard user state publish failed');
		try {
			await getWorkerService().addJob(
				'tetatetPublishSoundboardUserState',
				{user_id: String(userId)},
				{skipLedger: true},
			);
		} catch (queueError) {
			Logger.error({error: queueError, user_id: String(userId), step: 'queue'}, 'soundboard user state not delivered');
		}
		return null;
	} finally {
		try {
			await settleIfAccountClosed(userId);
		} catch (error) {
			Logger.error({error, user_id: String(userId)}, 'soundboard user state settle failed');
		}
	}
}
const result = async (id: bigint) => (await publishUserState(id)) ?? toUserState(await loadUserState(id), {});
const current = async (id: bigint) => toUserState(await loadUserState(id), {});
const check = async (user: User, ipKey: string | null) => {
	assertSoundboardEnabled(user);
	await checkSoundboardIpLimit('mutate', ipKey);
};
export async function addFavorite({
	user,
	ipKey,
	soundId,
}: {
	user: User;
	ipKey: string | null;
	soundId: bigint;
}): Promise<SoundboardUserState> {
	await check(user, ipKey);
	const {openAccountWriteFence} = await import('./SoundboardAccountDeletion');
	const fence = await openAccountWriteFence(user.id);
	const sound = await sounds.getSound(soundId);
	if (
		sound?.state !== 'live' ||
		sound.owner_kind !== 'guild' ||
		!(await getGuildRepository().getMember(createGuildID(sound.owner_id), user.id))
	)
		throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_SOUND, 404);
	const scope = favoritesQuotaScope(user.id),
		kv = getSoundboardDeps().kv;
	const attempt = () =>
		lockSoundboardReference(favKey(user.id, soundId), async () => {
			if (await refs.getFavorite(user.id, soundId)) return 'exists' as const;
			const reservation = randomUUID();
			if (
				(await reserveQuotaSlot({
					scope,
					limit: SOUNDBOARD_MAX_FAVORITES,
					reservationId: reservation,
					nowMs: getSoundboardDeps().now(),
					fence,
				})) === 'full'
			)
				return 'full' as const;
			let inserted = false;
			try {
				fence.assertFresh();
				await refs.insertFavorite({
					user_id: user.id,
					sound_id: soundId,
					guild_id: sound.owner_id,
					created_at: new Date(getSoundboardDeps().now()),
				});
				inserted = true;
			} finally {
				if (fence.isFresh()) {
					if (inserted) await kv.commitQuota(scope, reservation);
					else await kv.releaseQuota(scope, reservation);
				}
			}
			return 'added' as const;
		});
	let outcome = await attempt();
	if (outcome === 'full') {
		await pruneStaleFavorites(user.id, await members(user.id));
		outcome = await attempt();
	}
	if (outcome === 'full')
		throw new SoundboardError(SoundboardErrorCodes.MAX_FAVORITES, 400, {max: SOUNDBOARD_MAX_FAVORITES});
	return outcome === 'exists' ? current(user.id) : result(user.id);
}
export async function removeFavorite({
	user,
	ipKey,
	soundId,
}: {
	user: User;
	ipKey: string | null;
	soundId: bigint;
}): Promise<SoundboardUserState> {
	await check(user, ipKey);
	const {openAccountWriteFence} = await import('./SoundboardAccountDeletion');
	const fence = await openAccountWriteFence(user.id);
	const {ensurePinsMigrated} = await import('./SoundboardPinMigration');
	await ensurePinsMigrated(user.id);
	const removed = await lockSoundboardReference(favKey(user.id, soundId), async () => {
		if (!(await refs.getFavorite(user.id, soundId))) return false;
		fence.assertFresh();
		await refs.deleteFavorite(user.id, soundId);
		fence.assertFresh();
		await getSoundboardDeps().kv.releaseQuota(favoritesQuotaScope(user.id), null);
		return true;
	});
	if (!removed) return current(user.id);
	try {
		await lockSoundboardReference(pinKey(user.id), async () => {
			const sound = await sounds.getSound(soundId);
			for (const row of await refs.listScopePins(user.id)) {
				const next = row.slots.map((p) =>
					p?.id === String(soundId) && (p.kind === 'favorite' || row.scope !== String(sound?.owner_id)) ? null : p,
				);
				if (next.some((p, i) => p !== row.slots[i])) {
					fence.assertFresh();
					await refs.putScopePins(user.id, row.scope, next, row.version, new Date(getSoundboardDeps().now()));
				}
			}
		});
	} catch (error) {
		if (!(error instanceof SoundboardError && error.code === SoundboardErrorCodes.STATE_BUSY)) throw error;
	}
	return result(user.id);
}
export async function setPins({
	user,
	ipKey,
	scope,
	slots,
}: {
	user: User;
	ipKey: string | null;
	scope: string;
	slots: Array<SoundboardSoundRef | null>;
}): Promise<SoundboardUserState & {scope: string; slots: Array<SoundboardSoundRef | null>; pin_version: number}> {
	await check(user, ipKey);
	const {openAccountWriteFence} = await import('./SoundboardAccountDeletion');
	const fence = await openAccountWriteFence(user.id);
	const {ensurePinsMigrated} = await import('./SoundboardPinMigration');
	await ensurePinsMigrated(user.id);
	if (scope !== 'dm' && !(await getGuildRepository().getMember(createGuildID(BigInt(scope)), user.id)))
		throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_GUILD, 404);
	const stored = await lockSoundboardReference(pinKey(user.id), async () => {
		const [favorites, guilds, row] = await Promise.all([
			refs.listFavorites(user.id),
			members(user.id),
			refs.getScopePins(user.id, scope),
		]);
		const favoriteIds = new Set(favorites.map((r) => String(r.sound_id)));
		const previous = new Set((row?.slots ?? []).filter((p) => p !== null).map((p) => `${p.kind}:${p.id}`));
		const normalized: Array<SoundboardSoundRef | null> = [];
		for (const [index, input] of slots.entries()) {
			if (!input) {
				normalized.push(null);
				continue;
			}
			const sound = await sounds.getSound(BigInt(input.id));
			const kind =
				input.kind === 'default' ||
				input.kind === 'trending' ||
				(input.kind === 'favorite' && sound?.owner_kind === 'guild' && String(sound.owner_id) === scope)
					? 'community'
					: input.kind;
			const ref = {...input, kind};
			const stale = isPinStale({ref, scope, sound, userId: String(user.id), memberGuildIds: guilds, favoriteIds});
			const own = sound?.state === 'live' && sound.owner_kind === 'user' && sound.owner_id === user.id;
			const guild = sound?.state === 'live' && sound.owner_kind === 'guild' && guilds.has(String(sound.owner_id));
			let valid: boolean | undefined;
			if (kind === 'personal') valid = own;
			else if (kind === 'community') valid = guild && String(sound?.owner_id) === scope;
			else valid = guild && favoriteIds.has(ref.id);
			if (!(previous.has(`${ref.kind}:${ref.id}`) && !stale) && !valid)
				throw new SoundboardError(SoundboardErrorCodes.INVALID_PIN, 400, {index});
			normalized.push(ref);
		}
		fence.assertFresh();
		const version = await refs.putScopePins(
			user.id,
			scope,
			normalized,
			row?.version ?? 0,
			new Date(getSoundboardDeps().now()),
		);
		return {slots: normalized, version};
	});
	return {...(await result(user.id)), scope, slots: stored.slots, pin_version: stored.version};
}
export async function updateSettings({
	user,
	ipKey,
	volume,
}: {
	user: User;
	ipKey: string | null;
	volume: number;
}): Promise<SoundboardUserState> {
	await check(user, ipKey);
	const {openAccountWriteFence} = await import('./SoundboardAccountDeletion');
	const fence = await openAccountWriteFence(user.id);
	fence.assertFresh();
	await refs.patchVolume(user.id, volume, new Date(getSoundboardDeps().now()));
	return result(user.id);
}
async function pruneStaleFavorites(userId: bigint, guilds: ReadonlySet<string>): Promise<number> {
	let removed = 0;
	for (const row of await refs.listFavorites(userId)) {
		if (!isFavoriteStale({sound: await sounds.getSound(row.sound_id), memberGuildIds: guilds})) continue;
		const attempt = await getSoundboardDeps().kv.withLock(favKey(userId, row.sound_id), ttl, async () => {
			if (
				(await refs.getFavorite(userId, row.sound_id)) &&
				isFavoriteStale({sound: await sounds.getSound(row.sound_id), memberGuildIds: guilds})
			) {
				await refs.deleteFavorite(userId, row.sound_id);
				await getSoundboardDeps().kv.releaseQuota(favoritesQuotaScope(userId), null);
				return true;
			}
			return false;
		});
		if (attempt.locked && attempt.value) removed++;
	}
	return removed;
}
export async function pruneUserReferences(
	userId: bigint,
): Promise<{favoritesRemoved: number; pinsCleared: number; pinScopesRemoved: number; skipped: boolean}> {
	const guilds = await members(userId);
	const favoritesRemoved = await pruneStaleFavorites(userId, guilds);
	const attempt = await getSoundboardDeps().kv.withLock(pinKey(userId), ttl, async () => {
		const [rows, favorites] = await Promise.all([refs.listScopePins(userId), refs.listFavorites(userId)]);
		const favoriteIds = new Set(favorites.map((r) => String(r.sound_id)));
		let pinsCleared = 0,
			pinScopesRemoved = 0;
		for (const row of rows) {
			if (row.scope !== 'dm' && !guilds.has(row.scope)) {
				await refs.deleteScopePins(userId, row.scope);
				pinScopesRemoved++;
				continue;
			}
			const slots = await Promise.all(
				row.slots.map(async (ref) => {
					if (
						ref &&
						isPinStale({
							ref,
							scope: row.scope,
							sound: await sounds.getSound(BigInt(ref.id)),
							userId: String(userId),
							memberGuildIds: guilds,
							favoriteIds,
						})
					) {
						pinsCleared++;
						return null;
					}
					return ref;
				}),
			);
			if (slots.some((p, i) => p !== row.slots[i]))
				await refs.putScopePins(userId, row.scope, slots, row.version, new Date(getSoundboardDeps().now()));
		}
		return {pinsCleared, pinScopesRemoved};
	});
	const {pinsCleared, pinScopesRemoved} = attempt.locked ? attempt.value : {pinsCleared: 0, pinScopesRemoved: 0};
	if (favoritesRemoved || pinsCleared || pinScopesRemoved) await publishUserState(userId);
	return {favoritesRemoved, pinsCleared, pinScopesRemoved, skipped: !attempt.locked};
}
export async function removeFavoritesForSound(
	soundId: bigint,
): Promise<{users: number; failed: number; more: boolean}> {
	let users = 0,
		failed = 0,
		more = false;
	try {
		const list = await refs.listFavoritersOfSound(soundId, SOUNDBOARD_DELETE_FAVORITE_CLEANUP_LIMIT);
		more = list.more;
		if (more) Logger.info({sound_id: String(soundId), more: true}, 'soundboard favorite cleanup deferred');
		for (let i = 0; i < list.userIds.length; i += 8)
			await Promise.all(
				list.userIds.slice(i, i + 8).map(async (id) => {
					try {
						const attempt = await getSoundboardDeps().kv.withLock(favKey(id, soundId), ttl, async () => {
							if (!(await refs.getFavorite(id, soundId))) return false;
							await refs.deleteFavorite(id, soundId);
							await getSoundboardDeps().kv.releaseQuota(favoritesQuotaScope(id), null);
							return true;
						});
						if (!attempt.locked) {
							failed++;
							return;
						}
						if (attempt.value) {
							users++;
							await publishUserState(id);
						}
					} catch (error) {
						failed++;
						Logger.error({error, sound_id: String(soundId), user_id: String(id)}, 'soundboard favorite cleanup failed');
					}
				}),
			);
	} catch (error) {
		failed++;
		Logger.error({error, sound_id: String(soundId)}, 'soundboard favorite cleanup failed');
	}
	return {users, failed, more};
}
export async function deleteSoundboardUserData(userId: bigint): Promise<void> {
	await refs.deleteUserReferences(userId);
}
