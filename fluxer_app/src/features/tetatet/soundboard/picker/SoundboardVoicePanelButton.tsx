// SPDX-License-Identifier: AGPL-3.0-or-later

import {SoundboardButton} from '@app/features/tetatet/soundboard/picker/SoundboardButton';
import styles from '@app/features/voice/components/VoiceConnectionStatus.module.css';

export function SoundboardVoicePanelButton() {
	return (
		<SoundboardButton
			className={styles.mediaButton}
			iconClassName={styles.mediaIcon}
			placement="right-end"
			data-flx="tetatet.soundboard.picker.soundboard-voice-panel-button.media-button"
		/>
	);
}
