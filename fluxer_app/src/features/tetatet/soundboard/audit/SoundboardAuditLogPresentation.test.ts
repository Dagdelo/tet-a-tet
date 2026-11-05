// SPDX-License-Identifier: AGPL-3.0-or-later

import {getTranslatedAuditLogActions} from '@app/features/app/config/AuditLogConstants';
import {AuditLogActionKind} from '@app/features/guild/components/modals/guild_tabs/GuildAuditLogTabConstants';
import {presentAuditLogEntry} from '@app/features/guild/utils/guild_tabs/audit_log/AuditLogPresentation';
import type {AuditLogPresentationContext} from '@app/features/guild/utils/guild_tabs/audit_log/AuditLogPresentationTypes';
import {UNKNOWN_ACTION_SUMMARY} from '@app/features/guild/utils/guild_tabs/audit_log/AuditLogSharedMessages';
import {getActionKind} from '@app/features/guild/utils/guild_tabs/GuildAuditLogTabUtils';
import {TETATET_SOUNDBOARD_AUDIT_ICONS} from '@app/features/tetatet/soundboard/audit/SoundboardAuditLogActions';
import {TETATET_SOUNDBOARD_AUDIT_PRESENTERS} from '@app/features/tetatet/soundboard/audit/SoundboardAuditLogPresentation';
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
	SOUNDBOARD_AUDIT_REJECT_REASON_ROW,
	SOUNDBOARD_AUDIT_REMOVED_DEFAULT_ROW,
	SOUNDBOARD_AUDIT_RENAMED_ROW,
	SOUNDBOARD_AUDIT_SUGGESTED_AS_ROW,
	SOUNDBOARD_AUDIT_SUGGESTION_APPROVE_BY_SUMMARY,
	SOUNDBOARD_AUDIT_SUGGESTION_APPROVE_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_SUGGESTION_REJECT_BY_SUMMARY,
	SOUNDBOARD_AUDIT_SUGGESTION_REJECT_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_SUGGESTIONS_OFF_ROW,
	SOUNDBOARD_AUDIT_SUGGESTIONS_ON_ROW,
	SOUNDBOARD_AUDIT_UNBLOCK_SUMMARY,
	SOUNDBOARD_AUDIT_UNBLOCK_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_UPDATE_SUMMARY,
	SOUNDBOARD_AUDIT_UPDATE_UNNAMED_SUMMARY,
	SOUNDBOARD_AUDIT_UPLOADER_ROW,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import type {GuildAuditLogEntryResponse} from '@fluxer/schema/src/domains/guild/GuildAuditLogSchemas';
import type {I18n} from '@lingui/core';
import {describe, expect, test, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: {message: string}) => ({id: descriptor.message, message: descriptor.message}),
}));

const ACTOR_ID = '100000000000000001';
const UPLOADER_ID = '100000000000000002';
const SOUND_ID = '100000000000000003';
const GUILD_ID = '100000000000000004';

const context: AuditLogPresentationContext = {
	guildId: GUILD_ID,
	getWebhookName: () => null,
	getEmojiName: () => null,
	getStickerName: () => null,
};

function entry(
	actionType: number,
	changes: GuildAuditLogEntryResponse['changes'],
	targetId: string = SOUND_ID,
): GuildAuditLogEntryResponse {
	return {
		id: '100000000000000010',
		action_type: actionType as GuildAuditLogEntryResponse['action_type'],
		user_id: ACTOR_ID,
		target_id: targetId,
		changes,
	};
}

const SOUND = {kind: 'name', value: 'Airhorn'};

describe('soundboard audit presenters', () => {
	test('230 names the sound from new_value, or falls back to the unnamed summary', () => {
		const named = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE, [{key: 'name', new_value: 'Airhorn'}]),
			context,
		);
		expect(named.summary.descriptor).toBe(SOUNDBOARD_AUDIT_CREATE_SUMMARY);
		expect(named.summary.values.sound).toEqual(SOUND);
		const unnamed = presentAuditLogEntry(entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE, []), context);
		expect(unnamed.summary.descriptor).toBe(SOUNDBOARD_AUDIT_CREATE_UNNAMED_SUMMARY);
	});

	test('231 names the sound and lists rename, emoji and default rows', () => {
		const result = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE, [
				{key: 'name', old_value: 'Horn', new_value: 'Airhorn'},
				{key: 'emoji', old_value: null, new_value: '📣'},
				{key: 'is_default', old_value: false, new_value: true},
			]),
			context,
		);
		expect(result.summary.descriptor).toBe(SOUNDBOARD_AUDIT_UPDATE_SUMMARY);
		expect(result.summary.values.sound).toEqual(SOUND);
		expect(result.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_RENAMED_ROW, 'neutral'],
			[SOUNDBOARD_AUDIT_EMOJI_SET_ROW, 'add'],
			[SOUNDBOARD_AUDIT_MADE_DEFAULT_ROW, 'add'],
		]);
	});

	test('231 with only is_default changed still names the sound and has one row', () => {
		const result = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE, [
				{key: 'name', old_value: 'Airhorn', new_value: 'Airhorn'},
				{key: 'is_default', old_value: true, new_value: false},
			]),
			context,
		);
		expect(result.summary.descriptor).toBe(SOUNDBOARD_AUDIT_UPDATE_SUMMARY);
		expect(result.summary.values.sound).toEqual(SOUND);
		expect(result.rows).toHaveLength(1);
		expect(result.rows[0]?.sentence.descriptor).toBe(SOUNDBOARD_AUDIT_REMOVED_DEFAULT_ROW);
		expect(result.rows[0]?.tone).toBe('remove');
	});

	test('231 shows the emoji removed row and the unnamed summary without a recorded name', () => {
		const result = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE, [{key: 'emoji', old_value: '📣', new_value: null}]),
			context,
		);
		expect(result.summary.descriptor).toBe(SOUNDBOARD_AUDIT_UPDATE_UNNAMED_SUMMARY);
		expect(result.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_EMOJI_REMOVED_ROW, 'remove'],
		]);
	});

	test('232 names the sound from old_value and shows the uploader only when it is not the actor', () => {
		const other = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE, [
				{key: 'name', old_value: 'Airhorn'},
				{key: 'creator_id', old_value: UPLOADER_ID},
			]),
			context,
		);
		expect(other.summary.descriptor).toBe(SOUNDBOARD_AUDIT_DELETE_SUMMARY);
		expect(other.summary.values.sound).toEqual(SOUND);
		expect(other.rows).toHaveLength(1);
		expect(other.rows[0]?.sentence.descriptor).toBe(SOUNDBOARD_AUDIT_UPLOADER_ROW);
		expect(other.rows[0]?.sentence.values.user).toEqual({kind: 'user', id: UPLOADER_ID});
		const own = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE, [
				{key: 'name', old_value: 'Airhorn'},
				{key: 'creator_id', old_value: ACTOR_ID},
			]),
			context,
		);
		expect(own.rows).toEqual([]);
		const unnamed = presentAuditLogEntry(entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE, []), context);
		expect(unnamed.summary.descriptor).toBe(SOUNDBOARD_AUDIT_DELETE_UNNAMED_SUMMARY);
	});

	test('233 lists four rows in key order', () => {
		const result = presentAuditLogEntry(
			entry(
				AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
				[
					{key: 'allow_external', old_value: false, new_value: true},
					{key: 'allow_personal', old_value: true, new_value: false},
					{key: 'channel_limit_per_min', old_value: 10, new_value: 20},
					{key: 'cooldown_s', old_value: 3, new_value: 0},
				],
				GUILD_ID,
			),
			context,
		);
		expect(result.summary.descriptor).toBe(SOUNDBOARD_AUDIT_POLICY_SUMMARY);
		expect(result.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_COOLDOWN_ROW, 'neutral'],
			[SOUNDBOARD_AUDIT_CHANNEL_LIMIT_ROW, 'neutral'],
			[SOUNDBOARD_AUDIT_PERSONAL_OFF_ROW, 'remove'],
			[SOUNDBOARD_AUDIT_EXTERNAL_ON_ROW, 'add'],
		]);
		expect(result.rows[0]?.sentence.values).toEqual({oldValue: 3, newValue: 0});
		expect(result.rows[1]?.sentence.values).toEqual({oldValue: 10, newValue: 20});
	});

	test('233 with one key has one row', () => {
		const on = presentAuditLogEntry(
			entry(
				AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
				[{key: 'allow_personal', old_value: false, new_value: true}],
				GUILD_ID,
			),
			context,
		);
		expect(on.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([[SOUNDBOARD_AUDIT_PERSONAL_ON_ROW, 'add']]);
		const off = presentAuditLogEntry(
			entry(
				AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
				[{key: 'allow_external', old_value: true, new_value: false}],
				GUILD_ID,
			),
			context,
		);
		expect(off.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_EXTERNAL_OFF_ROW, 'remove'],
		]);
	});

	test('234 and 235 name the sound from new_value and old_value, with an unnamed fallback', () => {
		const block = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK, [{key: 'name', new_value: 'Airhorn'}]),
			context,
		);
		expect(block.summary.descriptor).toBe(SOUNDBOARD_AUDIT_BLOCK_SUMMARY);
		expect(block.summary.values.sound).toEqual(SOUND);
		const blockUnnamed = presentAuditLogEntry(entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK, []), context);
		expect(blockUnnamed.summary.descriptor).toBe(SOUNDBOARD_AUDIT_BLOCK_UNNAMED_SUMMARY);
		const unblock = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK, [{key: 'name', old_value: 'Airhorn'}]),
			context,
		);
		expect(unblock.summary.descriptor).toBe(SOUNDBOARD_AUDIT_UNBLOCK_SUMMARY);
		expect(unblock.summary.values.sound).toEqual(SOUND);
		const unblockUnnamed = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK, []),
			context,
		);
		expect(unblockUnnamed.summary.descriptor).toBe(SOUNDBOARD_AUDIT_UNBLOCK_UNNAMED_SUMMARY);
	});

	test('233 shows the allow_suggestions toggle row on and off', () => {
		const on = presentAuditLogEntry(
			entry(
				AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
				[{key: 'allow_suggestions', old_value: false, new_value: true}],
				GUILD_ID,
			),
			context,
		);
		expect(on.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([[SOUNDBOARD_AUDIT_SUGGESTIONS_ON_ROW, 'add']]);
		const off = presentAuditLogEntry(
			entry(
				AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
				[{key: 'allow_suggestions', old_value: true, new_value: false}],
				GUILD_ID,
			),
			context,
		);
		expect(off.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_SUGGESTIONS_OFF_ROW, 'remove'],
		]);
	});

	test('236 names the sound and the suggester, with rows for emoji and default', () => {
		const result = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE, [
				{key: 'name', new_value: 'Airhorn'},
				{key: 'emoji', new_value: '📣'},
				{key: 'is_default', new_value: true},
				{key: 'creator_id', new_value: UPLOADER_ID},
			]),
			context,
		);
		expect(result.summary.descriptor).toBe(SOUNDBOARD_AUDIT_SUGGESTION_APPROVE_BY_SUMMARY);
		expect(result.summary.values.sound).toEqual(SOUND);
		expect(result.summary.values.user).toEqual({kind: 'user', id: UPLOADER_ID});
		expect(result.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_EMOJI_SET_ROW, 'add'],
			[SOUNDBOARD_AUDIT_MADE_DEFAULT_ROW, 'add'],
		]);
	});

	test('236 with suggested_name adds the suggested-as row, without it and without a default has none', () => {
		const renamed = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE, [
				{key: 'name', new_value: 'Airhorn'},
				{key: 'is_default', new_value: false},
				{key: 'creator_id', new_value: UPLOADER_ID},
				{key: 'suggested_name', new_value: 'horn'},
			]),
			context,
		);
		expect(renamed.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_SUGGESTED_AS_ROW, 'neutral'],
		]);
		expect(renamed.rows[0]?.sentence.values.name).toEqual({kind: 'name', value: 'horn'});
		const plain = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE, [
				{key: 'name', new_value: 'Airhorn'},
				{key: 'creator_id', new_value: UPLOADER_ID},
			]),
			context,
		);
		expect(plain.rows).toEqual([]);
		const unnamed = presentAuditLogEntry(entry(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE, []), context);
		expect(unnamed.summary.descriptor).toBe(SOUNDBOARD_AUDIT_SUGGESTION_APPROVE_UNNAMED_SUMMARY);
	});

	test('237 names the sound and the suggester from old_value, with a reason row only when given', () => {
		const withReason = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT, [
				{key: 'name', old_value: 'Airhorn'},
				{key: 'creator_id', old_value: UPLOADER_ID},
				{key: 'reason', old_value: 'Too loud'},
			]),
			context,
		);
		expect(withReason.summary.descriptor).toBe(SOUNDBOARD_AUDIT_SUGGESTION_REJECT_BY_SUMMARY);
		expect(withReason.summary.values.sound).toEqual(SOUND);
		expect(withReason.summary.values.user).toEqual({kind: 'user', id: UPLOADER_ID});
		expect(withReason.rows.map((r) => [r.sentence.descriptor, r.tone])).toEqual([
			[SOUNDBOARD_AUDIT_REJECT_REASON_ROW, 'neutral'],
		]);
		expect(withReason.rows[0]?.sentence.values.reason).toEqual({kind: 'text', value: 'Too loud'});
		const without = presentAuditLogEntry(
			entry(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT, [
				{key: 'name', old_value: 'Airhorn'},
				{key: 'creator_id', old_value: UPLOADER_ID},
			]),
			context,
		);
		expect(without.rows).toEqual([]);
		const unnamed = presentAuditLogEntry(entry(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT, []), context);
		expect(unnamed.summary.descriptor).toBe(SOUNDBOARD_AUDIT_SUGGESTION_REJECT_UNNAMED_SUMMARY);
	});

	test('no soundboard action falls back to the unknown summary', () => {
		for (const action of Object.keys(TETATET_SOUNDBOARD_AUDIT_PRESENTERS)) {
			const result = presentAuditLogEntry(entry(Number(action), []), context);
			expect(result.summary.descriptor).not.toBe(UNKNOWN_ACTION_SUMMARY);
		}
		expect(presentAuditLogEntry(entry(999, []), context).summary.descriptor).toBe(UNKNOWN_ACTION_SUMMARY);
	});
});

describe('soundboard audit actions', () => {
	test('getActionKind gives create, update and delete', () => {
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE)).toBe(AuditLogActionKind.CREATE);
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK)).toBe(AuditLogActionKind.CREATE);
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE)).toBe(AuditLogActionKind.UPDATE);
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE)).toBe(AuditLogActionKind.UPDATE);
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE)).toBe(AuditLogActionKind.DELETE);
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK)).toBe(AuditLogActionKind.DELETE);
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE)).toBe(AuditLogActionKind.CREATE);
		expect(getActionKind(AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT)).toBe(AuditLogActionKind.DELETE);
	});

	test('every soundboard action has an icon', () => {
		expect(Object.keys(TETATET_SOUNDBOARD_AUDIT_ICONS)).toHaveLength(8);
	});

	test('getTranslatedAuditLogActions contains the six labels', () => {
		const i18n = {_: (descriptor: {message?: string}) => descriptor.message ?? ''} as unknown as I18n;
		const actions = getTranslatedAuditLogActions(i18n);
		const byValue = new Map(actions.map((action) => [action.value, action]));
		const expected: Array<[number, string]> = [
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE, 'Sound added'],
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE, 'Sound updated'],
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE, 'Sound deleted'],
			[AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE, 'Soundboard settings updated'],
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK, 'Sound blocked'],
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK, 'Sound unblocked'],
		];
		for (const [value, label] of expected) {
			const action = byValue.get(value as AuditLogActionType);
			expect(action?.label).toBe(label);
			expect(action?.targetType).toBe('all');
		}
	});
});
