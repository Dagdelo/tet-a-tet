// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import type {SoundboardPickerResponse, SoundboardPolicy} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {getSoundboardGuildSoundService} from './SoundboardGuildSoundService';
import {evaluateSoundPlayability} from './SoundboardPlayability';
import {SoundboardReferenceRepository} from './SoundboardReferenceRepository';
import {isFavoriteStale, isPinStale} from './SoundboardReferences';
import {SoundboardRepository} from './SoundboardRepository';
import {toSoundEntry} from './SoundboardSerializers';
import {listPersonal} from './SoundboardSoundService';
import type {TetatetSoundRow} from './SoundboardTables';
import {dmTrendingScope, guildTrendingScope, listTrendingSounds} from './SoundboardTrending';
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
	const refs = new SoundboardReferenceRepository();
	const repo = new SoundboardRepository();
	const [personal, favorites, memberIds, settings, blocks, defaults] = await Promise.all([
		listPersonal(user.id),
		refs.listFavorites(user.id),
		getUserRepository().getUserGuildIds(user.id),
		refs.getUserSettings(user.id),
		guildId === null ? [] : refs.listBlocks(guildId),
		guildId === null ? [] : getSoundboardGuildSoundService().listLiveDefaults(createGuildID(guildId)),
	]);
	const memberships = new Set(memberIds.map(String));
	const favoriteIds = new Set(favorites.map((r) => String(r.sound_id)));
	const blockedIds = new Set(blocks.map((r) => String(r.sound_id)));
	const ids = new Set([
		...favorites.map((r) => String(r.sound_id)),
		...settings.pins.filter((p) => p !== null).map((p) => p.id),
	]);
	const rows = new Map(await Promise.all([...ids].map(async (id) => [id, await repo.getSound(BigInt(id))] as const)));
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
	const pinned = settings.pins.flatMap((ref) => {
		if (!ref) return [];
		const sound = rows.get(ref.id) ?? null;
		return sound &&
			!isPinStale({ref, sound, userId: String(user.id), memberGuildIds: memberships, favoriteIds}) &&
			playable(sound)
			? [sound]
			: [];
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
	const trending = await listTrendingSounds({
		scope: guildId === null ? dmTrendingScope(user.id) : guildTrendingScope(guildId),
		nowMs,
		isPlayable: playable,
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
	return {
		server_time: nowMs,
		pinned: pinned.map(entry),
		trending: trending.map(entry),
		defaults: defaults.filter(playable).map(entry),
		favorites: favs.map(entry),
		personal: personal.filter(playable).map(entry),
		...(policy ? {personal_allowed: policy.allow_personal, suggestions_allowed: suggestionsAllowed ?? false} : {}),
	};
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
