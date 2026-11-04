// SPDX-License-Identifier: AGPL-3.0-or-later
import type {TetatetSoundRow} from './SoundboardTables';

export type SoundPlayability = 'ok' | 'not_playable' | 'personal_disabled' | 'external_disabled' | 'blocked';

export function evaluateSoundPlayability({
	sound,
	senderId,
	guildId,
	allowPersonal,
	allowExternal = true,
	isFavorite = false,
	senderMemberOfOwner = false,
	blockedHere = false,
}: {
	sound: TetatetSoundRow | null;
	senderId: string;
	guildId: string | null;
	allowPersonal: boolean;
	allowExternal?: boolean;
	isFavorite?: boolean;
	senderMemberOfOwner?: boolean;
	blockedHere?: boolean;
}): SoundPlayability {
	if (sound?.state !== 'live') return 'not_playable';
	if (sound.owner_kind === 'user') {
		if (String(sound.owner_id) !== senderId) return 'not_playable';
		return guildId !== null && !allowPersonal ? 'personal_disabled' : 'ok';
	}
	if (guildId !== null && String(sound.owner_id) === guildId) return blockedHere ? 'blocked' : 'ok';
	if (!isFavorite || !senderMemberOfOwner) return 'not_playable';
	if (guildId === null) return 'ok';
	if (!allowExternal) return 'external_disabled';
	return blockedHere ? 'blocked' : 'ok';
}
