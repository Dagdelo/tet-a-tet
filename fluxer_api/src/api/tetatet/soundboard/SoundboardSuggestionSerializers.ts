// SPDX-License-Identifier: AGPL-3.0-or-later
import {toSoundEntry} from './SoundboardSerializers';
import type {TetatetSoundRow} from './SoundboardTables';
export function toSuggestionEntry(row: TetatetSoundRow, url?: {url: string; expiresAtMs: number}) {
	if (row.approval === null) throw new Error('Sound is not a suggestion');
	return {
		sound: toSoundEntry(row, url),
		status: row.approval,
		suggested_at: row.created_at.toISOString(),
		reviewed_by: row.reviewed_by === null ? null : String(row.reviewed_by),
		reviewed_at: row.reviewed_at?.toISOString() ?? null,
		reason: row.review_reason,
	};
}
