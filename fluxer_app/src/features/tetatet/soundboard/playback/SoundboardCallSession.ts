// SPDX-License-Identifier: AGPL-3.0-or-later

import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import {startSoundboardSessionSync} from '@app/features/tetatet/soundboard/state/SoundboardSessionSync';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';

let startedCallKey: string | null = null;

export function startSoundboardCallSession(): void {
	startSoundboardSessionSync();
	if (!isSoundboardEnabled() || !MediaEngine.connected) {
		startedCallKey = null;
		return;
	}
	const callKey = `${MediaEngine.channelId}:${MediaEngine.connectionId}`;
	if (callKey === startedCallKey) return;
	startedCallKey = callKey;
	SoundboardPlaybackEngine.ensureContext();
	void SoundboardServerClock.ensureSample();
}

export function resetSoundboardCallSession(): void {
	startedCallKey = null;
}
