// SPDX-License-Identifier: AGPL-3.0-or-later

import type {
	AuditLogDetailRow,
	AuditLogDomainResult,
	AuditLogPresenter,
	AuditLogSentence,
} from '@app/features/guild/utils/guild_tabs/audit_log/AuditLogPresentationTypes';
import {
	actorPlaceholder,
	namePlaceholder,
	readBoolean,
	readChange,
	readNumber,
	readSnowflake,
	readString,
	row,
	textPlaceholder,
} from '@app/features/guild/utils/guild_tabs/audit_log/AuditLogValues';
import {
	SOUNDBOARD_AUDIT_BLOCK_SUMMARY,
	SOUNDBOARD_AUDIT_BLOCK_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_CHANNEL_LIMIT_ROW,
	SOUNDBOARD_AUDIT_COOLDOWN_ROW,
	SOUNDBOARD_AUDIT_CREATE_SUMMARY,
	SOUNDBOARD_AUDIT_CREATE_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_DELETE_SUMMARY,
	SOUNDBOARD_AUDIT_DELETE_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_EMOJI_REMOVED_ROW,
	SOUNDBOARD_AUDIT_EMOJI_SET_ROW,
	SOUNDBOARD_AUDIT_EXTERNAL_OFF_ROW,
	SOUNDBOARD_AUDIT_EXTERNAL_ON_ROW,
	SOUNDBOARD_AUDIT_MADE_DEFAULT_ROW,
	SOUNDBOARD_AUDIT_PERSONAL_OFF_ROW,
	SOUNDBOARD_AUDIT_PERSONAL_ON_ROW,
	SOUNDBOARD_AUDIT_POLICY_SUMMARY,
	SOUNDBOARD_AUDIT_REMOVED_DEFAULT_ROW,
	SOUNDBOARD_AUDIT_RENAMED_ROW,
	SOUNDBOARD_AUDIT_UNBLOCK_SUMMARY,
	SOUNDBOARD_AUDIT_UNBLOCK_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_UPDATE_SUMMARY,
	SOUNDBOARD_AUDIT_UPDATE_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_UPLOADER_ROW,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import type {GuildAuditLogEntryResponse} from '@fluxer/schema/src/domains/guild/GuildAuditLogSchemas';
import type {TetatetSoundboardAuditLogActionType} from '@fluxer/schema/src/domains/tetatet/SoundboardAuditLog';
import type {MessageDescriptor} from '@lingui/core';

function readOldName(entry: GuildAuditLogEntryResponse): string | null {
	return readString(readChange(entry, 'name')?.oldValue);
}

function readNewName(entry: GuildAuditLogEntryResponse): string | null {
	return readString(readChange(entry, 'name')?.newValue);
}

function nameSummary(
	entry: GuildAuditLogEntryResponse,
	name: string | null,
	named: MessageDescriptor,
	unnamed: MessageDescriptor,
): AuditLogSentence {
	const actor = actorPlaceholder(entry);
	return name === null
		? {descriptor: unnamed, values: {actor}}
		: {descriptor: named, values: {actor, sound: namePlaceholder(name)}};
}

function presentSound(summary: AuditLogSentence, rows: Array<AuditLogDetailRow> = []): AuditLogDomainResult {
	return {summary, rows, blocks: []};
}

function presentSoundCreate(entry: GuildAuditLogEntryResponse): AuditLogDomainResult {
	return presentSound(
		nameSummary(entry, readNewName(entry), SOUNDBOARD_AUDIT_CREATE_SUMMARY, SOUNDBOARD_AUDIT_CREATE_UNNAMED_SUMMARY),
	);
}

function presentSoundUpdate(entry: GuildAuditLogEntryResponse): AuditLogDomainResult {
	const rows: Array<AuditLogDetailRow> = [];
	const oldName = readOldName(entry);
	const newName = readNewName(entry);
	if (oldName !== null && newName !== null && oldName !== newName) {
		rows.push(
			row('name', 'neutral', SOUNDBOARD_AUDIT_RENAMED_ROW, {
				oldName: namePlaceholder(oldName),
				newName: namePlaceholder(newName),
			}),
		);
	}
	const emoji = readChange(entry, 'emoji');
	if (emoji !== null) {
		const emojiText = readString(emoji.newValue);
		rows.push(
			emojiText === null
				? row('emoji', 'remove', SOUNDBOARD_AUDIT_EMOJI_REMOVED_ROW)
				: row('emoji', 'add', SOUNDBOARD_AUDIT_EMOJI_SET_ROW, {emoji: textPlaceholder(emojiText)}),
		);
	}
	const isDefault = readBoolean(readChange(entry, 'is_default')?.newValue);
	if (isDefault !== null) {
		rows.push(
			isDefault
				? row('is_default', 'add', SOUNDBOARD_AUDIT_MADE_DEFAULT_ROW)
				: row('is_default', 'remove', SOUNDBOARD_AUDIT_REMOVED_DEFAULT_ROW),
		);
	}
	return presentSound(
		nameSummary(entry, newName ?? oldName, SOUNDBOARD_AUDIT_UPDATE_SUMMARY, SOUNDBOARD_AUDIT_UPDATE_UNNAMED_SUMMARY),
		rows,
	);
}

function presentSoundDelete(entry: GuildAuditLogEntryResponse): AuditLogDomainResult {
	const creatorId = readSnowflake(readChange(entry, 'creator_id')?.oldValue);
	const rows: Array<AuditLogDetailRow> =
		creatorId === null || creatorId === entry.user_id
			? []
			: [row('uploader', 'neutral', SOUNDBOARD_AUDIT_UPLOADER_ROW, {user: {kind: 'user', id: creatorId}})];
	return presentSound(
		nameSummary(entry, readOldName(entry), SOUNDBOARD_AUDIT_DELETE_SUMMARY, SOUNDBOARD_AUDIT_DELETE_UNNAMED_SUMMARY),
		rows,
	);
}

function numberRow(
	entry: GuildAuditLogEntryResponse,
	key: string,
	descriptor: MessageDescriptor,
): AuditLogDetailRow | null {
	const change = readChange(entry, key);
	if (change === null) return null;
	const oldValue = readNumber(change.oldValue);
	const newValue = readNumber(change.newValue);
	if (oldValue === null || newValue === null) return null;
	return row(key, 'neutral', descriptor, {oldValue, newValue});
}

function toggleRow(
	entry: GuildAuditLogEntryResponse,
	key: string,
	on: MessageDescriptor,
	off: MessageDescriptor,
): AuditLogDetailRow | null {
	const enabled = readBoolean(readChange(entry, key)?.newValue);
	if (enabled === null) return null;
	return enabled ? row(key, 'add', on) : row(key, 'remove', off);
}

function presentPolicyUpdate(entry: GuildAuditLogEntryResponse): AuditLogDomainResult {
	const rows = [
		numberRow(entry, 'cooldown_s', SOUNDBOARD_AUDIT_COOLDOWN_ROW),
		numberRow(entry, 'channel_limit_per_min', SOUNDBOARD_AUDIT_CHANNEL_LIMIT_ROW),
		toggleRow(entry, 'allow_personal', SOUNDBOARD_AUDIT_PERSONAL_ON_ROW, SOUNDBOARD_AUDIT_PERSONAL_OFF_ROW),
		toggleRow(entry, 'allow_external', SOUNDBOARD_AUDIT_EXTERNAL_ON_ROW, SOUNDBOARD_AUDIT_EXTERNAL_OFF_ROW),
	].filter((candidate): candidate is AuditLogDetailRow => candidate !== null);
	return presentSound({descriptor: SOUNDBOARD_AUDIT_POLICY_SUMMARY, values: {actor: actorPlaceholder(entry)}}, rows);
}

function presentSoundBlock(entry: GuildAuditLogEntryResponse): AuditLogDomainResult {
	return presentSound(
		nameSummary(entry, readNewName(entry), SOUNDBOARD_AUDIT_BLOCK_SUMMARY, SOUNDBOARD_AUDIT_BLOCK_UNNAMED_SUMMARY),
	);
}

function presentSoundUnblock(entry: GuildAuditLogEntryResponse): AuditLogDomainResult {
	return presentSound(
		nameSummary(entry, readOldName(entry), SOUNDBOARD_AUDIT_UNBLOCK_SUMMARY, SOUNDBOARD_AUDIT_UNBLOCK_UNNAMED_SUMMARY),
	);
}

export const TETATET_SOUNDBOARD_AUDIT_PRESENTERS: Record<TetatetSoundboardAuditLogActionType, AuditLogPresenter> = {
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE]: presentSoundCreate,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE]: presentSoundUpdate,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE]: presentSoundDelete,
	[AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE]: presentPolicyUpdate,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK]: presentSoundBlock,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK]: presentSoundUnblock,
};
