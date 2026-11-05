// SPDX-License-Identifier: AGPL-3.0-or-later
import type {GuildID, UserID} from '@app/api/BrandedTypes';
import type {GuildAuditLogChange} from '@app/api/guild/GuildAuditLogTypes';
import {getGuildAuditLogService} from '@app/api/middleware/ServiceSingletons';
import type {TetatetSoundboardAuditLogActionType} from '@fluxer/schema/src/domains/tetatet/SoundboardAuditLog';
import type {TetatetSoundRow} from './SoundboardTables';
export async function recordSoundboardAudit(input: {
	guildId: GuildID;
	actorId: UserID;
	action: TetatetSoundboardAuditLogActionType;
	targetId: string;
	reason: string | null;
	changes: GuildAuditLogChange;
}): Promise<void> {
	if (input.changes.length)
		await getGuildAuditLogService().record({
			guildId: input.guildId,
			userId: input.actorId,
			action: input.action,
			targetId: input.targetId,
			auditLogReason: input.reason,
			changes: input.changes,
		});
}
export function soundAuditSnapshot(row: TetatetSoundRow) {
	return {
		name: row.name,
		emoji: row.emoji,
		is_default: row.is_default,
		creator_id: String(row.creator_id),
		duration_ms: row.duration_ms,
	};
}
export function soundUpdateChanges(before: TetatetSoundRow, after: TetatetSoundRow): GuildAuditLogChange {
	const changes = getGuildAuditLogService().computeChanges(
		{emoji: before.emoji, is_default: before.is_default},
		{emoji: after.emoji, is_default: after.is_default},
	);
	changes.unshift({key: 'name', old_value: before.name, new_value: after.name});
	return changes;
}

export function suggestionApproveChanges(row: TetatetSoundRow, original: TetatetSoundRow): GuildAuditLogChange {
	const changes = getGuildAuditLogService().computeChanges(null, soundAuditSnapshot(row));
	if (row.name !== original.name) changes.push({key: 'suggested_name', new_value: original.name});
	return changes;
}
export function suggestionRejectChanges(row: TetatetSoundRow, reason: string | null): GuildAuditLogChange {
	const changes = getGuildAuditLogService().computeChanges(
		{name: row.name, creator_id: String(row.creator_id), duration_ms: row.duration_ms},
		null,
	);
	if (reason !== null) changes.push({key: 'reason', old_value: reason});
	return changes;
}
