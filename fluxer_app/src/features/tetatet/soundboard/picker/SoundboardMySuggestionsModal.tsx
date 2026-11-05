// SPDX-License-Identifier: AGPL-3.0-or-later

import {ConfirmModal} from '@app/features/app/components/dialogs/ConfirmModal';
import * as Modal from '@app/features/app/components/dialogs/Modal';
import {CANCEL_DESCRIPTOR, TRY_AGAIN_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	buildMySuggestionRows,
	type MySuggestionRow,
} from '@app/features/tetatet/soundboard/picker/SoundboardMySuggestionsModel';
import styles from '@app/features/tetatet/soundboard/picker/SoundboardPicker.module.css';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {
	SOUNDBOARD_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_REASON_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_STATUS_APPROVED_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_STATUS_PENDING_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_STATUS_REJECTED_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_STATUS_WITHDRAWN_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_WITHDRAW_CONFIRM_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_WITHDRAW_DESCRIPTOR,
	SOUNDBOARD_SUGGESTIONS_EMPTY_DESCRIPTOR,
	SOUNDBOARD_YOUR_SUGGESTIONS_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import SoundboardSuggestions from '@app/features/tetatet/soundboard/state/SoundboardSuggestions';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import type {MessageDescriptor} from '@lingui/core';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useEffect} from 'react';

const logger = new Logger('SoundboardMySuggestionsModal');

const STATUS_DESCRIPTORS: Record<MySuggestionRow['status'], MessageDescriptor> = {
	pending: SOUNDBOARD_SUGGESTION_STATUS_PENDING_DESCRIPTOR,
	approved: SOUNDBOARD_SUGGESTION_STATUS_APPROVED_DESCRIPTOR,
	rejected: SOUNDBOARD_SUGGESTION_STATUS_REJECTED_DESCRIPTOR,
	withdrawn: SOUNDBOARD_SUGGESTION_STATUS_WITHDRAWN_DESCRIPTOR,
};

interface SoundboardMySuggestionsModalProps {
	guildId: string;
}

export const SoundboardMySuggestionsModal = observer(({guildId}: SoundboardMySuggestionsModalProps) => {
	const {i18n} = useLingui();
	useEffect(() => {
		void SoundboardSuggestions.loadMine(guildId, {force: true});
	}, [guildId]);

	const list = SoundboardSuggestions.get(guildId, 'mine');
	const rows = buildMySuggestionRows(list.entries);
	const showRetry = list.error !== null && !list.loaded;
	const showEmpty = !showRetry && list.loaded && rows.length === 0;
	const close = () => ModalCommands.popByType(SoundboardMySuggestionsModal);

	const preview = async (row: MySuggestionRow) => {
		SoundboardPlaybackEngine.ensureContext();
		try {
			const url = await SoundboardSuggestions.urlFor(guildId, row.soundId, 'mine');
			if (!url) return;
			await SoundboardPlaybackEngine.play({
				hash: row.entry.sound.hash,
				url,
				issuedAt: SoundboardServerClock.serverNow(),
			});
		} catch (error) {
			logger.warn('Suggestion preview failed', {error_name: error instanceof Error ? error.name : undefined});
		}
	};

	const withdraw = async (row: MySuggestionRow) => {
		try {
			await SoundboardSuggestions.withdraw(guildId, row.soundId);
		} catch (error) {
			logger.warn('Suggestion withdraw failed', {error_name: error instanceof Error ? error.name : undefined});
			ToastCommands.error(i18n._(SOUNDBOARD_SAVE_FAILED_DESCRIPTOR));
			void SoundboardSuggestions.loadMine(guildId, {force: true});
		}
	};

	const confirmWithdraw = (row: MySuggestionRow) => {
		ModalCommands.push(
			ModalCommands.modal(() => (
				<ConfirmModal
					title={i18n._(SOUNDBOARD_SUGGESTION_WITHDRAW_CONFIRM_DESCRIPTOR, {name: row.entry.sound.name})}
					description={row.entry.sound.name}
					primaryText={i18n._(SOUNDBOARD_SUGGESTION_WITHDRAW_DESCRIPTOR)}
					primaryVariant="danger"
					secondaryText={i18n._(CANCEL_DESCRIPTOR)}
					onPrimary={() => withdraw(row)}
					data-flx="tetatet.soundboard.suggestions.mine.withdraw-confirm"
				/>
			)),
		);
	};

	return (
		<Modal.Root size="small" centered data-flx="tetatet.soundboard.suggestions.mine.modal-root">
			<Modal.Header
				title={i18n._(SOUNDBOARD_YOUR_SUGGESTIONS_DESCRIPTOR)}
				onClose={close}
				data-flx="tetatet.soundboard.suggestions.mine.modal-header"
			/>
			<Modal.Content padding="default" data-flx="tetatet.soundboard.suggestions.mine.modal-content">
				<div className={styles.heardBody} data-flx="tetatet.soundboard.suggestions.mine.body">
					{showRetry ? (
						<div data-flx="tetatet.soundboard.suggestions.mine.error">
							<Button
								variant="secondary"
								small
								onClick={() => void SoundboardSuggestions.loadMine(guildId, {force: true})}
								data-flx="tetatet.soundboard.suggestions.mine.retry"
							>
								{i18n._(TRY_AGAIN_DESCRIPTOR)}
							</Button>
						</div>
					) : null}
					{showEmpty ? (
						<p className={styles.stateText} data-flx="tetatet.soundboard.suggestions.mine.empty">
							{i18n._(SOUNDBOARD_SUGGESTIONS_EMPTY_DESCRIPTOR)}
						</p>
					) : null}
					{showRetry
						? null
						: rows.map((row) => (
								<div key={row.soundId} className={styles.heardRow} data-flx="tetatet.soundboard.suggestions.mine.row">
									<div className={styles.heardText} data-flx="tetatet.soundboard.suggestions.mine.row-text">
										<span className={styles.heardName} data-flx="tetatet.soundboard.suggestions.mine.row-name">
											{row.label}
										</span>
										<span className={styles.suggestionStatus} data-flx="tetatet.soundboard.suggestions.mine.row-status">
											{i18n._(STATUS_DESCRIPTORS[row.status])}
										</span>
										{row.reason !== null ? (
											<span
												className={styles.suggestionReason}
												data-flx="tetatet.soundboard.suggestions.mine.row-reason"
											>
												{i18n._(SOUNDBOARD_SUGGESTION_REASON_DESCRIPTOR, {reason: row.reason})}
											</span>
										) : null}
									</div>
									<div className={styles.suggestionActions} data-flx="tetatet.soundboard.suggestions.mine.row-actions">
										{row.canPreview ? (
											<Button
												variant="secondary"
												small
												onClick={() => void preview(row)}
												data-flx="tetatet.soundboard.suggestions.mine.preview-button"
											>
												{i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR)}
											</Button>
										) : null}
										{row.canWithdraw ? (
											<Button
												variant="secondary"
												small
												onClick={() => confirmWithdraw(row)}
												data-flx="tetatet.soundboard.suggestions.mine.withdraw-button"
											>
												{i18n._(SOUNDBOARD_SUGGESTION_WITHDRAW_DESCRIPTOR)}
											</Button>
										) : null}
									</div>
								</div>
							))}
				</div>
			</Modal.Content>
		</Modal.Root>
	);
});

SoundboardMySuggestionsModal.displayName = 'SoundboardMySuggestionsModal';

export function openSoundboardMySuggestionsModal(guildId: string): void {
	ModalCommands.push(
		ModalCommands.modal(() => (
			<SoundboardMySuggestionsModal
				guildId={guildId}
				data-flx="tetatet.soundboard.suggestions.mine.open.soundboard-my-suggestions-modal"
			/>
		)),
	);
}
