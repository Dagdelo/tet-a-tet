// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {SOUNDBOARD_DM_PIN_SCOPE, SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardPickerResponse, SoundboardPolicy} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardError} from './SoundboardErrors';
import {getSoundboardGuildSoundService} from './SoundboardGuildSoundService';
import {ensurePinsMigrated, legacyPinsForScope} from './SoundboardPinMigration';
import {evaluateSoundPlayability} from './SoundboardPlayability';
import {SoundboardReferenceRepository} from './SoundboardReferenceRepository';
import {isFavoriteStale, isPinStale} from './SoundboardReferences';
import {SoundboardRepository} from './SoundboardRepository';
import {toSoundEntry} from './SoundboardSerializers';
import {getSoundboardDeps} from './SoundboardServices';
import {listPersonal} from './SoundboardSoundService';
import type {TetatetSoundRow} from './SoundboardTables';
import {dmTrendingScope, guildTrendingScope, rankTrending} from './SoundboardTrending';
import {mintSoundboardUrl} from './SoundboardUrlSigner';

async function buildPicker({
	user,
	guildId,
	policy,
	nowMs,
	suggestionsAllowed,
}: {
	user: User;
	guildId: bigint | null;
	policy: SoundboardPolicy | null;
	nowMs: number;
	suggestionsAllowed?: boolean;
}): Promise<SoundboardPickerResponse> {
	const started = Date.now();
	const scope = guildId === null ? SOUNDBOARD_DM_PIN_SCOPE : String(guildId);
	const refs = new SoundboardReferenceRepository();
	const repo = new SoundboardRepository();
	const {kv} = getSoundboardDeps();
	let busy = false;
	try {
		await ensurePinsMigrated(user.id);
	} catch (error) {
		if (!(error instanceof SoundboardError && error.code === SoundboardErrorCodes.STATE_BUSY)) throw error;
		busy = true;
	}
	const bestEffort = <T>(promise: Promise<Array<T>>) =>
		promise.catch((error) => {
			Logger.warn({error}, 'soundboard picker stats read failed');
			return [] as Array<T>;
		});
	const [personal, favorites, memberIds, scopeRow, blocks, community, recent, counts, settings] = await Promise.all([
		listPersonal(user.id),
		refs.listFavorites(user.id),
		getUserRepository().getUserGuildIds(user.id),
		busy ? null : refs.getScopePins(user.id, scope),
		guildId === null ? [] : refs.listBlocks(guildId),
		guildId === null ? [] : getSoundboardGuildSoundService().listLive(createGuildID(guildId)),
		bestEffort(kv.readRecentPlays(String(user.id), nowMs)),
		bestEffort(kv.readTrending(guildId === null ? dmTrendingScope(user.id) : guildTrendingScope(guildId), nowMs)),
		busy ? refs.getUserSettings(user.id) : null,
	]);
	const memberships = new Set(memberIds.map(String));
	const favoriteIds = new Set(favorites.map((r) => String(r.sound_id)));
	const blockedIds = new Set(blocks.map((r) => String(r.sound_id)));
	const rows = new Map([...personal, ...community].map((row) => [String(row.sound_id), row]));
	const refsToLoad = busy ? settings!.legacyPins : (scopeRow?.slots ?? []);
	const ids = new Set([...favoriteIds, ...refsToLoad.flatMap((ref) => (ref ? [ref.id] : []))]);
	const missing = [...ids].filter((id) => !rows.has(id));
	let soundQueries = guildId === null ? 1 : 2;
	if (missing.length) {
		soundQueries++;
		for (const [id, row] of await repo.getSounds(missing.map(BigInt))) rows.set(String(id), row);
	}
	const slots = busy
		? legacyPinsForScope({
				legacy: settings!.legacyPins,
				scope,
				userId: String(user.id),
				sounds: rows,
				memberGuildIds: memberships,
				favoriteIds,
			})
		: (scopeRow?.slots ?? []);
	const pinSlots = slots.map((ref) =>
		ref &&
		!isPinStale({
			ref,
			sound: rows.get(ref.id) ?? null,
			scope,
			userId: String(user.id),
			memberGuildIds: memberships,
			favoriteIds,
		})
			? ref
			: null,
	);
	const playable = (sound: TetatetSoundRow) =>
		evaluateSoundPlayability({
			sound,
			senderId: String(user.id),
			guildId: guildId === null ? null : String(guildId),
			allowPersonal: policy?.allow_personal ?? true,
			allowExternal: policy?.allow_external ?? true,
			isFavorite: favoriteIds.has(String(sound.sound_id)),
			senderMemberOfOwner: memberships.has(String(sound.owner_id)),
			blockedHere: blockedIds.has(String(sound.sound_id)),
		}) === 'ok';
	const pinned = pinSlots.flatMap((ref) => {
		const sound = ref ? rows.get(ref.id) : undefined;
		return sound && playable(sound) ? [sound] : [];
	});
	const favs = favorites
		.sort(
			(a, b) =>
				a.created_at.getTime() - b.created_at.getTime() ||
				(a.sound_id < b.sound_id ? -1 : Number(a.sound_id > b.sound_id)),
		)
		.flatMap((fav) => {
			const sound = rows.get(String(fav.sound_id)) ?? null;
			return sound && !isFavoriteStale({sound, memberGuildIds: memberships}) && playable(sound) ? [sound] : [];
		});
	const entries = new Map<string, ReturnType<typeof toSoundEntry>>();
	const entry = (sound: TetatetSoundRow) => {
		const id = String(sound.sound_id);
		let result = entries.get(id);
		if (!result) {
			result = toSoundEntry(sound, mintSoundboardUrl({soundId: id, hash: sound.hash, userId: String(user.id), nowMs}));
			entries.set(id, result);
		}
		return result;
	};
	const playableCommunity = community.filter(playable);
	const playablePersonal = personal.filter(playable);
	const visibleIds = new Set(
		[...pinned, ...playableCommunity, ...favs, ...playablePersonal].map((row) => String(row.sound_id)),
	);
	const result: SoundboardPickerResponse = {
		server_time: nowMs,
		scope,
		pin_slots: pinSlots,
		pin_version: busy ? 0 : (scopeRow?.version ?? 0),
		pinned: pinned.map(entry),
		community: playableCommunity.map(entry),
		recent: recent
			.filter((item) => visibleIds.has(item.soundId))
			.map((item) => ({id: item.soundId, last_played_at: item.lastMs})),
		play_counts: rankTrending(counts.filter((item) => item.count > 0 && visibleIds.has(item.soundId))).map((item) => ({
			id: item.soundId,
			count: item.count,
			last_played_at: item.lastMs,
		})),
		trending: [],
		defaults: [],
		favorites: favs.map(entry),
		personal: playablePersonal.map(entry),
		...(policy ? {personal_allowed: policy.allow_personal, suggestions_allowed: suggestionsAllowed ?? false} : {}),
	};
	Logger.info(
		{
			scope_kind: guildId === null ? 'dm' : 'guild',
			community: result.community.length,
			favorites: result.favorites.length,
			personal: result.personal.length,
			sound_queries: soundQueries,
			build_ms: Date.now() - started,
		},
		'soundboard picker built',
	);
	return result;
}
export const buildDmPicker = (input: {user: User; nowMs: number}) =>
	buildPicker({...input, guildId: null, policy: null});
export const buildGuildPicker = (input: {
	user: User;
	guildId: bigint;
	policy: SoundboardPolicy;
	nowMs: number;
	suggestionsAllowed: boolean;
}) => buildPicker(input);
