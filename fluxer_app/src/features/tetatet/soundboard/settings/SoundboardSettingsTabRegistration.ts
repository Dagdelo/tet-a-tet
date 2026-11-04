// SPDX-License-Identifier: AGPL-3.0-or-later

import {SOUNDBOARD_SETTINGS_TAB_DESCRIPTOR} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SpeakerHighIcon} from '@phosphor-icons/react';

export const SOUNDBOARD_GUILD_SETTINGS_TAB_DESCRIPTOR = {
	type: 'soundboard' as const,
	category: 'expressions' as const,
	label: SOUNDBOARD_SETTINGS_TAB_DESCRIPTOR,
	icon: SpeakerHighIcon,
	permission: [Permissions.CREATE_EXPRESSIONS, Permissions.MANAGE_EXPRESSIONS, Permissions.MANAGE_GUILD],
};

export function isTetatetGuildSettingsTabEnabled(type: string): boolean {
	if (type === SOUNDBOARD_GUILD_SETTINGS_TAB_DESCRIPTOR.type) return isSoundboardEnabled();
	return true;
}
