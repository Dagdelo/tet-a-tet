// SPDX-License-Identifier: AGPL-3.0-or-later
import type {TetatetSoundRow} from './SoundboardTables';
export function toSoundEntry(row: TetatetSoundRow, url?: {url: string; expiresAtMs: number}) {
	return {
		id: row.sound_id.toString(),
		name: row.name,
		emoji: row.emoji,
		owner_kind: row.owner_kind,
		owner_id: row.owner_id.toString(),
		creator_id: row.creator_id.toString(),
		hash: row.hash,
		duration_ms: row.duration_ms,
		size_bytes: row.size_bytes,
		is_default: row.is_default,
		created_at: row.created_at.toISOString(),
		...(url ? {url: url.url, url_expires_at: url.expiresAtMs} : {}),
	};
}
