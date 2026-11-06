// SPDX-License-Identifier: AGPL-3.0-or-later
import type {SoundboardSoundRef} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {TetatetSoundRow} from './SoundboardTables';

export function isFavoriteStale({
	sound,
	memberGuildIds,
}: {
	sound: TetatetSoundRow | null;
	memberGuildIds: ReadonlySet<string>;
}): boolean {
	return sound?.state !== 'live' || sound.owner_kind !== 'guild' || !memberGuildIds.has(String(sound.owner_id));
}
export function isPinStale({
	ref,
	scope,
	sound,
	userId,
	memberGuildIds,
	favoriteIds,
}: {
	ref: SoundboardSoundRef;
	scope: string;
	sound: TetatetSoundRow | null;
	userId: string;
	memberGuildIds: ReadonlySet<string>;
	favoriteIds: ReadonlySet<string>;
}): boolean {
	return (
		sound?.state !== 'live' ||
		(sound.owner_kind === 'user' ? String(sound.owner_id) !== userId : !memberGuildIds.has(String(sound.owner_id))) ||
		(sound.owner_kind === 'guild' && scope !== String(sound.owner_id) && !favoriteIds.has(ref.id)) ||
		(ref.kind === 'favorite' && !favoriteIds.has(ref.id))
	);
}
