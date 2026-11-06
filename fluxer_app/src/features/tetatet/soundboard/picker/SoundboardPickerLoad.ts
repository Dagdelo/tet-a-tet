// SPDX-License-Identifier: AGPL-3.0-or-later

import {fetchSoundboardPicker, toSoundboardError} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {pickerPrefetchOrder} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSections';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import SoundboardPickerState from '@app/features/tetatet/soundboard/state/SoundboardPickerState';
import {SoundboardErrorCodes, type SoundboardPickerSort} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardPickerResponse} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

export interface SoundboardPickerLoadResult {
	stale: boolean;
	failed: boolean;
	error?: unknown;
	picker?: SoundboardPickerResponse;
}

export async function loadSoundboardPickerPolicy(
	channelId: string | null,
	options: {isGuild?: boolean; sort?: SoundboardPickerSort} = {},
): Promise<SoundboardPickerLoadResult> {
	const token = SoundboardPickerState.begin();
	if (!channelId) return {stale: false, failed: false};
	try {
		const picker = await fetchSoundboardPicker(channelId);
		if (!SoundboardPickerState.isCurrent(token)) return {stale: true, failed: false};
		SoundboardPickerState.setPersonalAllowed(token, picker.personal_allowed !== false);
		const order = pickerPrefetchOrder(
			{pinned: picker.pinned, community: picker.community, favorites: picker.favorites, personal: picker.personal},
			{
				isGuild: options.isGuild === true,
				...(options.sort ? {sort: options.sort} : {}),
				recent: picker.recent,
				playCounts: picker.play_counts,
			},
		);
		for (const entry of order) {
			if (entry.url) SoundboardPlaybackEngine.prefetch({hash: entry.hash, url: entry.url});
		}
		return {stale: false, failed: false, picker};
	} catch (error) {
		if (!SoundboardPickerState.isCurrent(token)) return {stale: true, failed: false};
		if (toSoundboardError(error).code === SoundboardErrorCodes.MISSING_PERMISSION) {
			SoundboardPickerState.setMissingPermission(token, true);
		}
		return {stale: false, failed: true, error};
	}
}
