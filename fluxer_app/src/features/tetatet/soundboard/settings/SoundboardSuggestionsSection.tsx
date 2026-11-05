// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {CANCEL_DESCRIPTOR, TRY_AGAIN_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {getCachedNumberFormat} from '@app/features/i18n/utils/IntlCache';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {toSoundboardError} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {
	SOUNDBOARD_COMMUNITY_LOAD_FAILED_DESCRIPTOR,
	SOUNDBOARD_EMOJI_DESCRIPTOR,
	SOUNDBOARD_NAME_DESCRIPTOR,
	SOUNDBOARD_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_SUGGESTED_BY_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_APPROVE_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_APPROVE_TITLE_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_MAKE_DEFAULT_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_REASON_LABEL_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_REJECT_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_REJECT_TITLE_DESCRIPTOR,
	SOUNDBOARD_SUGGESTIONS_HEADING_DESCRIPTOR,
	SOUNDBOARD_SUGGESTIONS_REVIEW_EMPTY_DESCRIPTOR,
	SOUNDBOARD_SUGGESTIONS_WAITING_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import styles from '@app/features/tetatet/soundboard/settings/SoundboardSettingsTab.module.css';
import {
	type ApproveDraft,
	approveDraftFromSound,
	buildApproveBody,
	buildRejectBody,
	createSuggestionsRefresher,
	getSuggestionErrorOutcome,
	getSuggestionRowButtons,
	isApproveDraftValid,
	SUGGESTIONS_POLL_INTERVAL_MS,
	shouldPollSuggestions,
	showMakeDefaultSwitch,
	sortSuggestions,
} from '@app/features/tetatet/soundboard/settings/SoundboardSuggestionsModel';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import SoundboardSuggestions from '@app/features/tetatet/soundboard/state/SoundboardSuggestions';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Input} from '@app/features/ui/components/form/FormInput';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import {Spinner} from '@app/features/ui/components/Spinner';
import Users from '@app/features/user/state/Users';
import {getNickname} from '@app/features/user/utils/NicknameUtils';
import {
	SOUNDBOARD_EMOJI_MAX_LENGTH,
	SOUNDBOARD_NAME_MAX_LENGTH,
	SOUNDBOARD_SUGGESTION_REASON_MAX_LENGTH,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {SoundboardSuggestionEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {useLingui} from '@lingui/react/macro';
import {ArrowsClockwiseIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

const logger = new Logger('SoundboardSuggestionsSection');

interface ApproveDialogProps {
	guildId: string;
	sound: SoundboardSoundEntry;
	canManage: boolean;
	onError: (error: unknown) => void;
	onMutated: () => Promise<void>;
}

const ApproveDialog: React.FC<ApproveDialogProps> = observer(({guildId, sound, canManage, onError, onMutated}) => {
	const {i18n} = useLingui();
	const [draft, setDraft] = useState<ApproveDraft>(() => approveDraftFromSound(sound));
	const [submitting, setSubmitting] = useState(false);
	const close = () => ModalCommands.popByType(ApproveDialog);

	const submit = async () => {
		if (submitting || !isApproveDraftValid(draft)) return;
		setSubmitting(true);
		try {
			await SoundboardSuggestions.approve(guildId, sound.id, buildApproveBody(sound, draft, canManage));
		} catch (error) {
			setSubmitting(false);
			close();
			onError(error);
			return;
		}
		close();
		await onMutated();
	};

	return (
		<Modal.Root size="small" centered data-flx="tetatet.soundboard.settings.suggestions.approve-root">
			<Modal.Header
				title={i18n._(SOUNDBOARD_SUGGESTION_APPROVE_TITLE_DESCRIPTOR, {name: sound.name})}
				onClose={close}
				data-flx="tetatet.soundboard.settings.suggestions.approve-header"
			/>
			<Modal.Content padding="default" data-flx="tetatet.soundboard.settings.suggestions.approve-content">
				<div className={styles.form} data-flx="tetatet.soundboard.settings.suggestions.approve-form">
					<Input
						label={i18n._(SOUNDBOARD_NAME_DESCRIPTOR)}
						value={draft.name}
						maxLength={SOUNDBOARD_NAME_MAX_LENGTH}
						autoComplete="off"
						autoFocus
						disabled={submitting}
						onChange={(event) => setDraft({...draft, name: event.target.value})}
						onKeyDown={(event) => {
							if (event.key === 'Enter') void submit();
						}}
						data-flx="tetatet.soundboard.settings.suggestions.approve-name"
					/>
					<Input
						label={i18n._(SOUNDBOARD_EMOJI_DESCRIPTOR)}
						value={draft.emoji}
						maxLength={SOUNDBOARD_EMOJI_MAX_LENGTH}
						autoComplete="off"
						disabled={submitting}
						onChange={(event) => setDraft({...draft, emoji: event.target.value})}
						onKeyDown={(event) => {
							if (event.key === 'Enter') void submit();
						}}
						data-flx="tetatet.soundboard.settings.suggestions.approve-emoji"
					/>
					{showMakeDefaultSwitch({canManage}) ? (
						<Switch
							label={i18n._(SOUNDBOARD_SUGGESTION_MAKE_DEFAULT_DESCRIPTOR)}
							value={draft.isDefault}
							disabled={submitting}
							onChange={(value) => setDraft({...draft, isDefault: value})}
							data-flx="tetatet.soundboard.settings.suggestions.approve-default"
						/>
					) : null}
				</div>
			</Modal.Content>
			<Modal.Footer data-flx="tetatet.soundboard.settings.suggestions.approve-footer">
				<Button variant="secondary" onClick={close} data-flx="tetatet.soundboard.settings.suggestions.approve-cancel">
					{i18n._(CANCEL_DESCRIPTOR)}
				</Button>
				<Button
					variant="primary"
					disabled={!isApproveDraftValid(draft)}
					submitting={submitting}
					onClick={() => void submit()}
					data-flx="tetatet.soundboard.settings.suggestions.approve-submit"
				>
					{i18n._(SOUNDBOARD_SUGGESTION_APPROVE_DESCRIPTOR)}
				</Button>
			</Modal.Footer>
		</Modal.Root>
	);
});

ApproveDialog.displayName = 'ApproveDialog';

interface RejectDialogProps {
	guildId: string;
	sound: SoundboardSoundEntry;
	onError: (error: unknown) => void;
	onMutated: () => Promise<void>;
}

const RejectDialog: React.FC<RejectDialogProps> = observer(({guildId, sound, onError, onMutated}) => {
	const {i18n} = useLingui();
	const [reason, setReason] = useState('');
	const [submitting, setSubmitting] = useState(false);
	const close = () => ModalCommands.popByType(RejectDialog);

	const submit = async () => {
		if (submitting) return;
		setSubmitting(true);
		try {
			await SoundboardSuggestions.reject(guildId, sound.id, buildRejectBody(reason));
		} catch (error) {
			setSubmitting(false);
			close();
			onError(error);
			return;
		}
		close();
		await onMutated();
	};

	return (
		<Modal.Root size="small" centered data-flx="tetatet.soundboard.settings.suggestions.reject-root">
			<Modal.Header
				title={i18n._(SOUNDBOARD_SUGGESTION_REJECT_TITLE_DESCRIPTOR, {name: sound.name})}
				onClose={close}
				data-flx="tetatet.soundboard.settings.suggestions.reject-header"
			/>
			<Modal.Content padding="default" data-flx="tetatet.soundboard.settings.suggestions.reject-content">
				<div className={styles.form} data-flx="tetatet.soundboard.settings.suggestions.reject-form">
					<Input
						label={i18n._(SOUNDBOARD_SUGGESTION_REASON_LABEL_DESCRIPTOR)}
						value={reason}
						maxLength={SOUNDBOARD_SUGGESTION_REASON_MAX_LENGTH}
						autoComplete="off"
						autoFocus
						disabled={submitting}
						onChange={(event) => setReason(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === 'Enter') void submit();
						}}
						data-flx="tetatet.soundboard.settings.suggestions.reject-reason"
					/>
				</div>
			</Modal.Content>
			<Modal.Footer data-flx="tetatet.soundboard.settings.suggestions.reject-footer">
				<Button variant="secondary" onClick={close} data-flx="tetatet.soundboard.settings.suggestions.reject-cancel">
					{i18n._(CANCEL_DESCRIPTOR)}
				</Button>
				<Button
					variant="danger"
					submitting={submitting}
					onClick={() => void submit()}
					data-flx="tetatet.soundboard.settings.suggestions.reject-submit"
				>
					{i18n._(SOUNDBOARD_SUGGESTION_REJECT_DESCRIPTOR)}
				</Button>
			</Modal.Footer>
		</Modal.Root>
	);
});

RejectDialog.displayName = 'RejectDialog';

interface SuggestionRowProps {
	guildId: string;
	entry: SoundboardSuggestionEntry;
	canReview: boolean;
	canManage: boolean;
	onError: (error: unknown) => void;
	onMutated: () => Promise<void>;
}

const SuggestionRow: React.FC<SuggestionRowProps> = observer(
	({guildId, entry, canReview, canManage, onError, onMutated}) => {
		const {i18n} = useLingui();
		const sound = entry.sound;
		const suggester = Users.getUser(sound.creator_id);
		const buttons = getSuggestionRowButtons({canReview, busy: false});
		const durationLabel = getCachedNumberFormat(i18n.locale, {
			style: 'unit',
			unit: 'second',
			unitDisplay: 'narrow',
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		}).format(sound.duration_ms / 1000);

		const preview = async () => {
			SoundboardPlaybackEngine.ensureContext();
			try {
				const url = await SoundboardSuggestions.urlFor(guildId, sound.id, 'pending');
				if (!url) return;
				await SoundboardPlaybackEngine.play({hash: sound.hash, url, issuedAt: SoundboardServerClock.serverNow()});
			} catch (error) {
				logger.warn('Suggestion preview failed', {error_name: error instanceof Error ? error.name : undefined});
			}
		};

		const openApprove = () => {
			ModalCommands.push(
				ModalCommands.modal(() => (
					<ApproveDialog
						guildId={guildId}
						sound={sound}
						canManage={canManage}
						onError={onError}
						onMutated={onMutated}
						data-flx="tetatet.soundboard.settings.suggestions.approve-dialog"
					/>
				)),
			);
		};

		const openReject = () => {
			ModalCommands.push(
				ModalCommands.modal(() => (
					<RejectDialog
						guildId={guildId}
						sound={sound}
						onError={onError}
						onMutated={onMutated}
						data-flx="tetatet.soundboard.settings.suggestions.reject-dialog"
					/>
				)),
			);
		};

		return (
			<div className={styles.row} data-flx="tetatet.soundboard.settings.suggestions.row">
				<span className={styles.emoji} aria-hidden="true" data-flx="tetatet.soundboard.settings.suggestions.row-emoji">
					{sound.emoji ?? ''}
				</span>
				<div className={styles.info} data-flx="tetatet.soundboard.settings.suggestions.row-info">
					<div className={styles.nameLine} data-flx="tetatet.soundboard.settings.suggestions.row-name-line">
						<span className={styles.name} data-flx="tetatet.soundboard.settings.suggestions.row-name">
							{sound.name}
						</span>
					</div>
					<div className={styles.meta} data-flx="tetatet.soundboard.settings.suggestions.row-meta">
						<span data-flx="tetatet.soundboard.settings.suggestions.row-duration">{durationLabel}</span>
						{suggester ? (
							<span data-flx="tetatet.soundboard.settings.suggestions.row-suggester">
								{i18n._(SOUNDBOARD_SUGGESTED_BY_DESCRIPTOR, {name: getNickname(suggester, guildId)})}
							</span>
						) : null}
					</div>
				</div>
				<div className={styles.actions} data-flx="tetatet.soundboard.settings.suggestions.row-actions">
					{buttons.preview ? (
						<Button
							variant="secondary"
							small
							onClick={() => void preview()}
							data-flx="tetatet.soundboard.settings.suggestions.row-preview"
						>
							{i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR)}
						</Button>
					) : null}
					{buttons.approve ? (
						<Button
							variant="primary"
							small
							onClick={openApprove}
							data-flx="tetatet.soundboard.settings.suggestions.row-approve"
						>
							{i18n._(SOUNDBOARD_SUGGESTION_APPROVE_DESCRIPTOR)}
						</Button>
					) : null}
					{buttons.reject ? (
						<Button
							variant="danger"
							small
							onClick={openReject}
							data-flx="tetatet.soundboard.settings.suggestions.row-reject"
						>
							{i18n._(SOUNDBOARD_SUGGESTION_REJECT_DESCRIPTOR)}
						</Button>
					) : null}
				</div>
			</div>
		);
	},
);

SuggestionRow.displayName = 'SuggestionRow';

const SoundboardSuggestionsSection: React.FC<{guildId: string; canManage: boolean}> = observer(
	({guildId, canManage}) => {
		const {i18n} = useLingui();
		const state = SoundboardSuggestions.get(guildId, 'pending');

		const refresher = useMemo(
			() => createSuggestionsRefresher(() => SoundboardSuggestions.loadPending(guildId, {force: true})),
			[guildId],
		);
		const refresh = useCallback(() => {
			void refresher.refresh();
		}, [refresher]);
		const onMutated = refresher.afterMutation;

		useEffect(() => {
			refresh();
			const timer = setInterval(() => {
				if (shouldPollSuggestions({canReview: true, focused: document.hasFocus()})) refresh();
			}, SUGGESTIONS_POLL_INTERVAL_MS);
			return () => clearInterval(timer);
		}, [refresh]);

		const handleError = (error: unknown) => {
			const {code, status} = toSoundboardError(error);
			logger.warn('Soundboard suggestion action failed', {code: code ?? undefined, status: status ?? undefined});
			const outcome = getSuggestionErrorOutcome(code);
			if (outcome.reload) refresh();
			ToastCommands.error(i18n._(outcome.message));
		};

		let body: React.ReactNode;
		if (state.error !== null && state.entries.length === 0) {
			body = (
				<div className={styles.state} data-flx="tetatet.soundboard.settings.suggestions.error">
					<p className={styles.stateText} data-flx="tetatet.soundboard.settings.suggestions.error-text">
						{i18n._(SOUNDBOARD_COMMUNITY_LOAD_FAILED_DESCRIPTOR)}
					</p>
					<Button variant="secondary" small onClick={refresh} data-flx="tetatet.soundboard.settings.suggestions.retry">
						{i18n._(TRY_AGAIN_DESCRIPTOR)}
					</Button>
				</div>
			);
		} else if (!state.loaded) {
			body = (
				<div className={styles.spinnerWrap} data-flx="tetatet.soundboard.settings.suggestions.loading">
					<Spinner data-flx="tetatet.soundboard.settings.suggestions.spinner" />
				</div>
			);
		} else if (state.entries.length === 0) {
			body = (
				<p className={styles.stateText} data-flx="tetatet.soundboard.settings.suggestions.empty">
					{i18n._(SOUNDBOARD_SUGGESTIONS_REVIEW_EMPTY_DESCRIPTOR)}
				</p>
			);
		} else {
			body = (
				<div className={styles.list} data-flx="tetatet.soundboard.settings.suggestions.list">
					{sortSuggestions(state.entries).map((entry) => (
						<SuggestionRow
							key={entry.sound.id}
							guildId={guildId}
							entry={entry}
							canReview
							canManage={canManage}
							onError={handleError}
							onMutated={onMutated}
							data-flx="tetatet.soundboard.settings.suggestions.suggestion-row"
						/>
					))}
				</div>
			);
		}

		return (
			<div className={styles.section} data-flx="tetatet.soundboard.settings.suggestions.section">
				<div className={styles.sectionHeader} data-flx="tetatet.soundboard.settings.suggestions.header">
					<div className={styles.nameLine} data-flx="tetatet.soundboard.settings.suggestions.title-line">
						<h3 className={styles.heading} data-flx="tetatet.soundboard.settings.suggestions.heading">
							{i18n._(SOUNDBOARD_SUGGESTIONS_HEADING_DESCRIPTOR)}
						</h3>
						{state.loaded && state.entries.length > 0 ? (
							<span className={styles.badge} data-flx="tetatet.soundboard.settings.suggestions.count-badge">
								{i18n._(SOUNDBOARD_SUGGESTIONS_WAITING_DESCRIPTOR, {count: state.entries.length})}
							</span>
						) : null}
					</div>
					<Button
						variant="secondary"
						small
						disabled={state.loading}
						aria-label={i18n._(TRY_AGAIN_DESCRIPTOR)}
						onClick={refresh}
						data-flx="tetatet.soundboard.settings.suggestions.refresh"
					>
						<ArrowsClockwiseIcon
							weight="bold"
							aria-hidden="true"
							data-flx="tetatet.soundboard.settings.soundboard-suggestions-section.arrows-clockwise-icon"
						/>
					</Button>
				</div>
				{body}
			</div>
		);
	},
);

SoundboardSuggestionsSection.displayName = 'SoundboardSuggestionsSection';

export default SoundboardSuggestionsSection;
