// SPDX-License-Identifier: AGPL-3.0-or-later

import {fetchSoundboardPicker, toSoundboardError} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import SoundboardPickerState from '@app/features/tetatet/soundboard/state/SoundboardPickerState';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

const PREFETCH_COUNT = 16;

export interface SoundboardPickerLoadResult {
	stale: boolean;
	failed: boolean;
	error?: unknown;
}

export async function loadSoundboardPickerPolicy(channelId: string | null): Promise<SoundboardPickerLoadResult> {
	const token = SoundboardPickerState.begin();
	if (!channelId) return {stale: false, failed: false};
	try {
		const picker = await fetchSoundboardPicker(channelId);
		if (!SoundboardPickerState.isCurrent(token)) return {stale: true, failed: false};
		SoundboardPickerState.setPersonalAllowed(token, picker.personal_allowed !== false);
		for (const entry of picker.personal.slice(0, PREFETCH_COUNT)) {
			if (entry.url) SoundboardPlaybackEngine.prefetch({hash: entry.hash, url: entry.url});
		}
		return {stale: false, failed: false};
	} catch (error) {
		if (!SoundboardPickerState.isCurrent(token)) return {stale: true, failed: false};
		if (toSoundboardError(error).code === SoundboardErrorCodes.MISSING_PERMISSION) {
			SoundboardPickerState.setMissingPermission(token, true);
		}
		return {stale: false, failed: true, error};
	}
}
