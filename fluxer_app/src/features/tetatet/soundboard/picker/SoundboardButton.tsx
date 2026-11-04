// SPDX-License-Identifier: AGPL-3.0-or-later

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
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {useLingui} from '@lingui/react/macro';
import {MusicNotesIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useEffect, useState} from 'react';

export const SoundboardButton = observer(({className, iconClassName}: {className?: string; iconClassName?: string}) => {
	const {i18n} = useLingui();
	const [element, setElement] = useState<HTMLButtonElement | null>(null);
	const visible = isSoundboardEnabled() && MediaEngine.connected && MediaEngine.guildId === null;

	useEffect(() => {
		if (visible) startSoundboardCallSession();
	}, [visible, MediaEngine.channelId, MediaEngine.connectionId]);

	useEffect(() => {
		if (!element) return;
		return registerSoundboardAnchor(element);
	}, [element]);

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
						onClick={toggleSoundboardPicker}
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
