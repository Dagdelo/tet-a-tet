// SPDX-License-Identifier: AGPL-3.0-or-later

import type {AuditLogActionDefinition} from '@app/features/app/config/AuditLogConstants';
import {
	SOUNDBOARD_AUDIT_SETTINGS_UPDATED_DESCRIPTOR,
	SOUNDBOARD_AUDIT_SOUND_ADDED_DESCRIPTOR,
	SOUNDBOARD_AUDIT_SOUND_BLOCKED_DESCRIPTOR,
	SOUNDBOARD_AUDIT_SOUND_DELETED_DESCRIPTOR,
	SOUNDBOARD_AUDIT_SOUND_UNBLOCKED_DESCRIPTOR,
	SOUNDBOARD_AUDIT_SOUND_UPDATED_DESCRIPTOR,
	SOUNDBOARD_AUDIT_SUGGESTION_APPROVED_DESCRIPTOR,
	SOUNDBOARD_AUDIT_SUGGESTION_REJECTED_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import type {TetatetSoundboardAuditLogActionType} from '@fluxer/schema/src/domains/tetatet/SoundboardAuditLog';
import type {IconWeight} from '@phosphor-icons/react';
import {SpeakerHighIcon, SpeakerXIcon} from '@phosphor-icons/react';
import type React from 'react';

type IconComponent = React.ComponentType<{size?: number | string; weight?: IconWeight; className?: string}>;

export const TETATET_SOUNDBOARD_AUDIT_LOG_ACTIONS: ReadonlyArray<AuditLogActionDefinition> = [
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE,
		label: SOUNDBOARD_AUDIT_SOUND_ADDED_DESCRIPTOR,
		targetType: 'all',
	},
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE,
		label: SOUNDBOARD_AUDIT_SOUND_UPDATED_DESCRIPTOR,
		targetType: 'all',
	},
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE,
		label: SOUNDBOARD_AUDIT_SOUND_DELETED_DESCRIPTOR,
		targetType: 'all',
	},
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
		label: SOUNDBOARD_AUDIT_SETTINGS_UPDATED_DESCRIPTOR,
		targetType: 'all',
	},
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK,
		label: SOUNDBOARD_AUDIT_SOUND_BLOCKED_DESCRIPTOR,
		targetType: 'all',
	},
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK,
		label: SOUNDBOARD_AUDIT_SOUND_UNBLOCKED_DESCRIPTOR,
		targetType: 'all',
	},
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE,
		label: SOUNDBOARD_AUDIT_SUGGESTION_APPROVED_DESCRIPTOR,
		targetType: 'all',
	},
	{
		value: AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT,
		label: SOUNDBOARD_AUDIT_SUGGESTION_REJECTED_DESCRIPTOR,
		targetType: 'all',
	},
];

export const TETATET_SOUNDBOARD_AUDIT_ICONS: Record<TetatetSoundboardAuditLogActionType, IconComponent> = {
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE]: SpeakerHighIcon,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE]: SpeakerHighIcon,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE]: SpeakerHighIcon,
	[AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE]: SpeakerHighIcon,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK]: SpeakerHighIcon,
	[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK]: SpeakerHighIcon,
	[AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE]: SpeakerHighIcon,
	[AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT]: SpeakerXIcon,
};

export const TETATET_SOUNDBOARD_CREATE_ACTIONS: ReadonlyArray<AuditLogActionType> = [
	AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE,
	AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK,
	AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE,
];

export const TETATET_SOUNDBOARD_UPDATE_ACTIONS: ReadonlyArray<AuditLogActionType> = [
	AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE,
	AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
];
