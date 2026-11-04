// SPDX-License-Identifier: AGPL-3.0-or-later

import {SoundboardPicker} from '@app/features/tetatet/soundboard/picker/SoundboardPicker';
import styles from '@app/features/tetatet/soundboard/picker/SoundboardPicker.module.css';
import {SOUNDBOARD_TITLE_DESCRIPTOR} from '@app/features/tetatet/soundboard/SoundboardMessages';
import * as PopoutCommands from '@app/features/ui/commands/PopoutCommands';
import type {PopoutPosition} from '@app/features/ui/popover';
import PopoutState from '@app/features/ui/state/Popout';
import {i18n} from '@lingui/core';

export const SOUNDBOARD_PICKER_POPOUT_KEY = 'tetatet-soundboard-picker';

const SoundboardPickerPopoutContent = () => (
	<div className={styles.popout} data-flx="tetatet.soundboard.picker.popout.content">
		<div
			className={styles.popoutTitle}
			data-flx="tetatet.soundboard.picker.soundboard-picker-popout.soundboard-picker-popout-content.popout-title"
		>
			{i18n._(SOUNDBOARD_TITLE_DESCRIPTOR)}
		</div>
		<SoundboardPicker data-flx="tetatet.soundboard.picker.popout.picker" />
	</div>
);

export function toggleSoundboardPickerPopout(target: HTMLElement, position: PopoutPosition = 'top'): void {
	if (SOUNDBOARD_PICKER_POPOUT_KEY in PopoutState.popouts) {
		PopoutCommands.close(SOUNDBOARD_PICKER_POPOUT_KEY);
		return;
	}
	PopoutCommands.open({
		key: SOUNDBOARD_PICKER_POPOUT_KEY,
		position,
		target,
		render: () => <SoundboardPickerPopoutContent data-flx="tetatet.soundboard.picker.popout.render" />,
		constrainHeight: true,
		shouldAutoUpdate: true,
	});
}
