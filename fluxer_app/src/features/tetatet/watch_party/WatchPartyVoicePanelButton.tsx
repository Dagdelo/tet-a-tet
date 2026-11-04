// SPDX-License-Identifier: AGPL-3.0-or-later

import {WatchPartyButton} from '@app/features/tetatet/watch_party/WatchPartyButton';
import panelStyles from '@app/features/tetatet/watch_party/WatchPartyVoicePanelButton.module.css';
import styles from '@app/features/voice/components/VoiceConnectionStatus.module.css';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';

// The call bar only existed once the call was connected. The panel shows while connecting, so wait for it here.
export const WatchPartyVoicePanelButton = observer(() => {
	if (!MediaEngine.connected) return null;
	return (
		<WatchPartyButton
			className={clsx(styles.mediaButton, panelStyles.panelButton)}
			iconClassName={styles.mediaIcon}
			data-flx="tetatet.watch-party.watch-party-voice-panel-button.media-button"
		/>
	);
});
