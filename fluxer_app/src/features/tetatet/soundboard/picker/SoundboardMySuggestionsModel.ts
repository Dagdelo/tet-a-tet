// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardSuggestionEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';

export interface MySuggestionRow {
	soundId: string;
	entry: SoundboardSuggestionEntry;
	status: SoundboardSuggestionEntry['status'];
	label: string;
	canPreview: boolean;
	canWithdraw: boolean;
	reason: string | null;
}

export function suggestionRowActions(entry: SoundboardSuggestionEntry): {
	canPreview: boolean;
	canWithdraw: boolean;
	reason: string | null;
} {
	return {
		canPreview: entry.status === 'pending' || entry.status === 'approved',
		canWithdraw: entry.status === 'pending',
		reason: entry.status === 'rejected' && entry.reason ? entry.reason : null,
	};
}

export function buildMySuggestionRows(entries: ReadonlyArray<SoundboardSuggestionEntry>): Array<MySuggestionRow> {
	return [...entries]
		.sort((a, b) => Date.parse(b.suggested_at) - Date.parse(a.suggested_at))
		.map((entry) => ({
			soundId: entry.sound.id,
			entry,
			status: entry.status,
			label: entry.sound.emoji ? `${entry.sound.emoji} ${entry.sound.name}` : entry.sound.name,
			...suggestionRowActions(entry),
		}));
}
