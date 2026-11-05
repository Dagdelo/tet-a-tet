// SPDX-License-Identifier: AGPL-3.0-or-later

import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';

export const TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPE_PAIRS = [
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE, 'TETATET_SOUNDBOARD_SOUND_CREATE', 'Soundboard sound was added'],
	[
		AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE,
		'TETATET_SOUNDBOARD_SOUND_UPDATE',
		'Soundboard sound was updated',
	],
	[
		AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE,
		'TETATET_SOUNDBOARD_SOUND_DELETE',
		'Soundboard sound was deleted',
	],
	[
		AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
		'TETATET_SOUNDBOARD_POLICY_UPDATE',
		'Soundboard settings were updated',
	],
	[
		AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK,
		'TETATET_SOUNDBOARD_SOUND_BLOCK',
		'Soundboard sound was blocked in the guild',
	],
	[
		AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK,
		'TETATET_SOUNDBOARD_SOUND_UNBLOCK',
		'Soundboard sound was unblocked in the guild',
	],
	[
		AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE,
		'TETATET_SOUNDBOARD_SUGGESTION_APPROVE',
		'Soundboard suggestion was approved',
	],
	[
		AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT,
		'TETATET_SOUNDBOARD_SUGGESTION_REJECT',
		'Soundboard suggestion was rejected',
	],
] as const;
export type TetatetSoundboardAuditLogActionType = (typeof TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPE_PAIRS)[number][0];
export const TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPES: ReadonlyArray<TetatetSoundboardAuditLogActionType> =
	TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPE_PAIRS.map(([value]) => value);
