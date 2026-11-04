// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardHeardEntry} from '@app/features/tetatet/soundboard/state/SoundboardRecentlyHeard';

export interface RecentlyHeardRow {
	soundId: string;
	soundName: string;
	senderName: string;
}

export function buildRecentlyHeardRows(
	entries: ReadonlyArray<SoundboardHeardEntry>,
	resolveName: (userId: string) => string | null,
	currentUserId: string | null,
): Array<RecentlyHeardRow> {
	return entries
		.filter((entry) => entry.senderId !== currentUserId)
		.map((entry) => ({
			soundId: entry.soundId,
			soundName: entry.name,
			senderName: resolveName(entry.senderId) ?? entry.senderId,
		}));
}
