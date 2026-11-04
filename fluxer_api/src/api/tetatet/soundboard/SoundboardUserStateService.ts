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
async function lock<T>(key: string, fn: () => Promise<T>): Promise<T> {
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
	const ids = new Set([
		...rows.map((r) => String(r.sound_id)),
		...settings.pins.filter((r) => r !== null).map((r) => r.id),
	]);
	const entries = await Promise.all([...ids].map(async (id) => [id, await sounds.getSound(BigInt(id))] as const));
	const byId = new Map(entries);
	const favorites = rows
		.map((r) => byId.get(String(r.sound_id)) ?? null)
		.filter((s): s is TetatetSoundRow => !isFavoriteStale({sound: s, memberGuildIds: guilds}));
	const favoriteIds = new Set(favorites.map((s) => String(s.sound_id)));
	const pins = settings.pins.map((ref) =>
		ref &&
		!isPinStale({ref, sound: byId.get(ref.id) ?? null, userId: String(userId), memberGuildIds: guilds, favoriteIds})
			? ref
			: null,
	);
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
		lock(favKey(user.id, soundId), async () => {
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
	const removed = await lock(favKey(user.id, soundId), async () => {
		if (!(await refs.getFavorite(user.id, soundId))) return false;
		fence.assertFresh();
		await refs.deleteFavorite(user.id, soundId);
		fence.assertFresh();
		await getSoundboardDeps().kv.releaseQuota(favoritesQuotaScope(user.id), null);
		return true;
	});
	if (!removed) return current(user.id);
	try {
		await lock(pinKey(user.id), async () => {
			const {pins} = await refs.getUserSettings(user.id);
			const next = pins.map((p) => (p?.kind === 'favorite' && p.id === String(soundId) ? null : p));
			if (next.some((p, i) => p !== pins[i])) {
				fence.assertFresh();
				await refs.patchPins(user.id, next, new Date(getSoundboardDeps().now()));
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
	slots,
}: {
	user: User;
	ipKey: string | null;
	slots: Array<SoundboardSoundRef | null>;
}): Promise<SoundboardUserState> {
	await check(user, ipKey);
	const {openAccountWriteFence} = await import('./SoundboardAccountDeletion');
	const fence = await openAccountWriteFence(user.id);
	await lock(pinKey(user.id), async () => {
		const [favorites, guilds, settings] = await Promise.all([
			refs.listFavorites(user.id),
			members(user.id),
			refs.getUserSettings(user.id),
		]);
		const favoriteIds = new Set(favorites.map((r) => String(r.sound_id)));
		const stored = new Set(settings.pins.filter((p) => p !== null).map((p) => `${p.kind}:${p.id}`));
		for (const [index, ref] of slots.entries()) {
			if (!ref) continue;
			const sound = await sounds.getSound(BigInt(ref.id));
			if (
				stored.has(`${ref.kind}:${ref.id}`) &&
				!isPinStale({ref, sound, userId: String(user.id), memberGuildIds: guilds, favoriteIds})
			)
				continue;
			const own = sound?.state === 'live' && sound.owner_kind === 'user' && sound.owner_id === user.id;
			const guild = sound?.state === 'live' && sound.owner_kind === 'guild' && guilds.has(String(sound.owner_id));
			let valid: boolean | undefined;
			if (ref.kind === 'personal') valid = own;
			else if (ref.kind === 'favorite') valid = guild && favoriteIds.has(ref.id);
			else if (ref.kind === 'default') valid = guild && sound?.is_default;
			else valid = own || guild;
			if (!valid) throw new SoundboardError(SoundboardErrorCodes.INVALID_PIN, 400, {index});
		}
		fence.assertFresh();
		await refs.patchPins(user.id, slots, new Date(getSoundboardDeps().now()));
	});
	return result(user.id);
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
): Promise<{favoritesRemoved: number; pinsCleared: number; skipped: boolean}> {
	const guilds = await members(userId);
	const favoritesRemoved = await pruneStaleFavorites(userId, guilds);
	const attempt = await getSoundboardDeps().kv.withLock(pinKey(userId), ttl, async () => {
		const [settings, favorites] = await Promise.all([refs.getUserSettings(userId), refs.listFavorites(userId)]);
		const favoriteIds = new Set(favorites.map((r) => String(r.sound_id)));
		let cleared = 0;
		const pins = await Promise.all(
			settings.pins.map(async (ref) => {
				if (
					ref &&
					isPinStale({
						ref,
						sound: await sounds.getSound(BigInt(ref.id)),
						userId: String(userId),
						memberGuildIds: guilds,
						favoriteIds,
					})
				) {
					cleared++;
					return null;
				}
				return ref;
			}),
		);
		if (cleared) await refs.patchPins(userId, pins, new Date(getSoundboardDeps().now()));
		return cleared;
	});
	const pinsCleared = attempt.locked ? attempt.value : 0;
	if (favoritesRemoved || pinsCleared) await publishUserState(userId);
	return {favoritesRemoved, pinsCleared, skipped: !attempt.locked};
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
