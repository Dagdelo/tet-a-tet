// SPDX-License-Identifier: AGPL-3.0-or-later

import EntranceSoundMasterVolume from '@app/features/tetatet/entrance_sound/EntranceSoundMasterVolume';
import EntranceSoundListenerPrefs from '@app/features/voice/state/EntranceSoundListenerPrefs';

export interface EntranceSoundListenerView {
	muted: boolean;
	/** Percent the slider shows: the override, or the master volume when there is none. */
	volume: number;
	usingDefault: boolean;
	masterVolume: number;
}

export function getEntranceSoundListenerView(userId: string): EntranceSoundListenerView {
	const override = EntranceSoundListenerPrefs.getOverride(userId);
	const masterVolume = EntranceSoundMasterVolume.getVolume();
	return {
		muted: EntranceSoundListenerPrefs.isMuted(userId),
		volume: override ?? masterVolume,
		usingDefault: override === null,
		masterVolume,
	};
}

/** The same three actions back the right-click menu and the profile popout. */
export function createEntranceSoundListenerActions(userId: string) {
	return {
		setMuted: (muted: boolean) => EntranceSoundListenerPrefs.setMuted(userId, muted),
		setVolume: (volume: number) => EntranceSoundListenerPrefs.setVolume(userId, volume),
		useDefault: () => EntranceSoundListenerPrefs.clearVolume(userId),
	};
}
