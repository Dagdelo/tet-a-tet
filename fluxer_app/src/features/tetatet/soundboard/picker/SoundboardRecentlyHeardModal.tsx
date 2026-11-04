// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import styles from '@app/features/tetatet/soundboard/picker/SoundboardPicker.module.css';
import {buildRecentlyHeardRows} from '@app/features/tetatet/soundboard/picker/SoundboardRecentlyHeardModel';
import {openSoundboardSoundReport} from '@app/features/tetatet/soundboard/report/SoundboardReport';
import {
	SOUNDBOARD_PLAYED_BY_DESCRIPTOR,
	SOUNDBOARD_REPORT_SOUND_ACTION_DESCRIPTOR,
	SOUNDBOARD_SOUNDS_YOU_HEARD_EMPTY_DESCRIPTOR,
	SOUNDBOARD_SOUNDS_YOU_HEARD_HINT_DESCRIPTOR,
	SOUNDBOARD_SOUNDS_YOU_HEARD_TITLE_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardRecentlyHeard from '@app/features/tetatet/soundboard/state/SoundboardRecentlyHeard';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import Users from '@app/features/user/state/Users';
import {getDisplayName} from '@app/features/user/utils/NicknameUtils';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';

function resolveSenderName(userId: string): string | null {
	const user = Users.getUser(userId);
	return user ? getDisplayName(user) : null;
}

export const SoundboardRecentlyHeardModal = observer(() => {
	const {i18n} = useLingui();
	const rows = buildRecentlyHeardRows(SoundboardRecentlyHeard.entries, resolveSenderName, Users.currentUserId);
	const close = () => ModalCommands.popByType(SoundboardRecentlyHeardModal);

	return (
		<Modal.Root size="small" centered data-flx="tetatet.soundboard.heard.modal-root">
			<Modal.Header
				title={i18n._(SOUNDBOARD_SOUNDS_YOU_HEARD_TITLE_DESCRIPTOR)}
				onClose={close}
				data-flx="tetatet.soundboard.heard.modal-header"
			/>
			<Modal.Content padding="default" data-flx="tetatet.soundboard.heard.modal-content">
				<div className={styles.heardBody} data-flx="tetatet.soundboard.heard.body">
					<p className={styles.stateText} data-flx="tetatet.soundboard.heard.hint">
						{i18n._(SOUNDBOARD_SOUNDS_YOU_HEARD_HINT_DESCRIPTOR)}
					</p>
					{rows.length === 0 ? (
						<p className={styles.stateText} data-flx="tetatet.soundboard.heard.empty">
							{i18n._(SOUNDBOARD_SOUNDS_YOU_HEARD_EMPTY_DESCRIPTOR)}
						</p>
					) : (
						rows.map((row) => (
							<div key={row.soundId} className={styles.heardRow} data-flx="tetatet.soundboard.heard.row">
								<div className={styles.heardText} data-flx="tetatet.soundboard.heard.row-text">
									<span className={styles.heardName} data-flx="tetatet.soundboard.heard.row-name">
										{row.soundName}
									</span>
									<span className={styles.heardSender} data-flx="tetatet.soundboard.heard.row-sender">
										{i18n._(SOUNDBOARD_PLAYED_BY_DESCRIPTOR, {name: row.senderName})}
									</span>
								</div>
								<Button
									variant="secondary"
									small
									onClick={() => {
										close();
										void openSoundboardSoundReport({soundId: row.soundId});
									}}
									data-flx="tetatet.soundboard.heard.report-button"
								>
									{i18n._(SOUNDBOARD_REPORT_SOUND_ACTION_DESCRIPTOR)}
								</Button>
							</div>
						))
					)}
				</div>
			</Modal.Content>
		</Modal.Root>
	);
});

SoundboardRecentlyHeardModal.displayName = 'SoundboardRecentlyHeardModal';

export function openSoundboardRecentlyHeardModal(): void {
	ModalCommands.push(
		ModalCommands.modal(() => (
			<SoundboardRecentlyHeardModal data-flx="tetatet.soundboard.heard.open.soundboard-recently-heard-modal" />
		)),
	);
}
