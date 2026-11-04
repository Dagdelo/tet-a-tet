// SPDX-License-Identifier: AGPL-3.0-or-later
import type {TetatetSoundRow} from './SoundboardTables';

export type SoundPlayability = 'ok' | 'not_playable' | 'personal_disabled';

export function evaluateSoundPlayability({
	sound,
	senderId,
	guildId,
	allowPersonal,
}: {
	sound: TetatetSoundRow | null;
	senderId: string;
	guildId: string | null;
	allowPersonal: boolean;
}): SoundPlayability {
	if (sound?.state !== 'live') return 'not_playable';
	if (sound.owner_kind === 'user') {
		if (String(sound.owner_id) !== senderId) return 'not_playable';
		return guildId !== null && !allowPersonal ? 'personal_disabled' : 'ok';
	}
	return guildId !== null && String(sound.owner_id) === guildId ? 'ok' : 'not_playable';
}
