// SPDX-License-Identifier: AGPL-3.0-or-later

import Permission from '@app/features/permissions/state/Permission';
import {SoundboardPickerSheet} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSheet';
import {
	isSoundboardAnchor,
	registerSoundboardAnchor,
	toggleSoundboardPicker,
} from '@app/features/tetatet/soundboard/picker/SoundboardToggle';
import {startSoundboardCallSession} from '@app/features/tetatet/soundboard/playback/SoundboardCallSession';
import {SOUNDBOARD_TITLE_DESCRIPTOR} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import type {PopoutPosition} from '@app/features/ui/popover';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {useLingui} from '@lingui/react/macro';
import {MusicNotesIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useEffect, useState} from 'react';

export function shouldRenderSoundboardButton(input: {
	flag: boolean;
	connected: boolean;
	guildId: string | null;
	canUseSoundboard: boolean;
}): boolean {
	return input.flag && input.connected && (input.guildId === null || input.canUseSoundboard);
}

interface SoundboardButtonProps {
	className?: string;
	iconClassName?: string;
	placement?: PopoutPosition;
}

export const SoundboardButton = observer(({className, iconClassName, placement}: SoundboardButtonProps) => {
	const {i18n} = useLingui();
	const [element, setElement] = useState<HTMLButtonElement | null>(null);
	const flag = isSoundboardEnabled();
	const connected = MediaEngine.connected;
	const guildId = MediaEngine.guildId;
	const channelId = MediaEngine.channelId;
	const visible = shouldRenderSoundboardButton({
		flag,
		connected,
		guildId,
		canUseSoundboard:
			guildId !== null && Permission.can(Permissions.USE_SOUNDBOARD, {channelId: channelId ?? undefined}),
	});

	useEffect(() => {
		if (flag && connected) startSoundboardCallSession();
	}, [flag, connected, channelId, MediaEngine.connectionId]);

	useEffect(() => {
		if (!element || !visible) return;
		return registerSoundboardAnchor(element, placement);
	}, [element, visible, placement]);

	if (!visible) return null;

	const label = i18n._(SOUNDBOARD_TITLE_DESCRIPTOR);
	return (
		<>
			<Tooltip text={label} data-flx="tetatet.soundboard.picker.button.tooltip">
				<FocusRing offset={-2} data-flx="tetatet.soundboard.picker.button.focus-ring">
					<button
						type="button"
						ref={setElement}
						className={className}
						onClick={() => toggleSoundboardPicker(element)}
						aria-label={label}
						aria-haspopup="dialog"
						data-flx="tetatet.soundboard.picker.button.click"
					>
						<MusicNotesIcon weight="bold" className={iconClassName} data-flx="tetatet.soundboard.picker.button.icon" />
					</button>
				</FocusRing>
			</Tooltip>
			{MobileLayout.isMobileLayout() && isSoundboardAnchor(element) ? (
				<SoundboardPickerSheet data-flx="tetatet.soundboard.picker.button.sheet" />
			) : null}
		</>
	);
});
