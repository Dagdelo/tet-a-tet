// SPDX-License-Identifier: AGPL-3.0-or-later

import EntranceSoundMasterVolume from '@app/features/tetatet/entrance_sound/EntranceSoundMasterVolume';
import {resolveEntranceSoundVolume} from '@app/features/tetatet/entrance_sound/EntranceSoundVolume';
import EntranceSoundListenerPrefs from '@app/features/voice/state/EntranceSoundListenerPrefs';

/** Percent for one person's entrance sound: their override if set, else the master volume. Mute gives 0. */
export function getEntranceSoundVolumePercent(userId: string): number {
	return resolveEntranceSoundVolume({
		masterPercent: EntranceSoundMasterVolume.getVolume(),
		overridePercent: EntranceSoundListenerPrefs.getOverride(userId),
		muted: EntranceSoundListenerPrefs.isMuted(userId),
	});
}
