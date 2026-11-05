// SPDX-License-Identifier: AGPL-3.0-or-later

import SoundboardSpeaking from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';
import {reaction} from 'mobx';
import {useSyncExternalStore} from 'react';

function subscribe(onChange: () => void): () => void {
	return reaction(() => SoundboardSpeaking.version, onChange);
}

function getSnapshot(): number {
	return SoundboardSpeaking.version;
}

// A counter that moves when a display-only speaking play starts or ends. Hooks that memoise speaking
// state off the media engine version add it, so a play that changes no voice state still refreshes them.
export function useSoundboardSpeakingVersion(): number {
	return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
