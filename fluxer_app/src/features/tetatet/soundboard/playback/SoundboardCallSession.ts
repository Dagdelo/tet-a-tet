// SPDX-License-Identifier: AGPL-3.0-or-later

import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import SoundboardSpeaking from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import {startSoundboardSessionSync} from '@app/features/tetatet/soundboard/state/SoundboardSessionSync';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {reaction} from 'mobx';

let startedCallKey: string | null = null;

export function startSoundboardCallSession(): void {
	startSoundboardSessionSync();
	if (!isSoundboardEnabled() || !MediaEngine.connected) {
		startedCallKey = null;
		SoundboardSpeaking.clear();
		return;
	}
	const callKey = `${MediaEngine.channelId}:${MediaEngine.connectionId}`;
	if (callKey === startedCallKey) return;
	startedCallKey = callKey;
	SoundboardSpeaking.clear();
	SoundboardPlaybackEngine.ensureContext();
	void SoundboardServerClock.ensureSample();
}

export function resetSoundboardCallSession(): void {
	startedCallKey = null;
}

// The picker button used to start the session when it mounted. It now lives only in the sidebar panel, which
// mobile and the compact DM strip don't render, so the session starts on the call itself. The gateway handler
// imports this module at boot.
if (typeof window !== 'undefined') {
	reaction(
		() => `${isSoundboardEnabled()}:${MediaEngine.connected}:${MediaEngine.channelId}:${MediaEngine.connectionId}`,
		() => startSoundboardCallSession(),
	);
}
