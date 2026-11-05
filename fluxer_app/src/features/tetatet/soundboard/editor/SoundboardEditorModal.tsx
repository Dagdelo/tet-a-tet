// SPDX-License-Identifier: AGPL-3.0-or-later

import Accessibility from '@app/features/accessibility/state/Accessibility';
import * as Modal from '@app/features/app/components/dialogs/Modal';
import {ExpressionPickerPopout} from '@app/features/expressions/components/popouts/ExpressionPickerPopout';
import {CANCEL_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {getCachedNumberFormat} from '@app/features/i18n/utils/IntlCache';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {uploadSoundboardSound} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {decodeSoundboardSource} from '@app/features/tetatet/soundboard/editor/SoundboardDecode';
import {dragCarriesFiles, pickDroppedFile} from '@app/features/tetatet/soundboard/editor/SoundboardDrop';
import {
	createGuildEditorDeps,
	createSuggestionEditorDeps,
	type SoundboardEditorErrorKey,
	SoundboardEditorFlow,
} from '@app/features/tetatet/soundboard/editor/SoundboardEditorFlow';
import styles from '@app/features/tetatet/soundboard/editor/SoundboardEditorModal.module.css';
import {soundboardEmojiFromPicker} from '@app/features/tetatet/soundboard/editor/SoundboardEmoji';
import {SOUNDBOARD_MAX_SOURCE_BYTES} from '@app/features/tetatet/soundboard/editor/SoundboardFileValidation';
import {startPlayheadLoop} from '@app/features/tetatet/soundboard/editor/SoundboardPlayhead';
import {createBrowserPreviewPlayer} from '@app/features/tetatet/soundboard/editor/SoundboardPreviewPlayer';
import {renderSoundboardClip, toPeaksBuffer} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {
	SOUNDBOARD_CHOOSE_FILE_DESCRIPTOR,
	SOUNDBOARD_CLEAR_EMOJI_DESCRIPTOR,
	SOUNDBOARD_DROP_ACTIVE_DESCRIPTOR,
	SOUNDBOARD_DROP_HINT_DESCRIPTOR,
	SOUNDBOARD_DURATION_RANGE_DESCRIPTOR,
	SOUNDBOARD_EMOJI_DESCRIPTOR,
	SOUNDBOARD_FILE_EMPTY_DESCRIPTOR,
	SOUNDBOARD_FILE_NOT_AUDIO_DESCRIPTOR,
	SOUNDBOARD_FILE_SILENT_DESCRIPTOR,
	SOUNDBOARD_FILE_TOO_LARGE_DESCRIPTOR,
	SOUNDBOARD_FILE_UNREADABLE_DESCRIPTOR,
	SOUNDBOARD_LIMITS_HINT_DESCRIPTOR,
	SOUNDBOARD_MAX_SOUNDS_DESCRIPTOR,
	SOUNDBOARD_NAME_DESCRIPTOR,
	SOUNDBOARD_NEW_SOUND_DESCRIPTOR,
	SOUNDBOARD_PICK_EMOJI_DESCRIPTOR,
	SOUNDBOARD_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_SAVE_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SAVING_DESCRIPTOR,
	SOUNDBOARD_STOP_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_SUGGEST_EDITOR_TITLE_DESCRIPTOR,
	SOUNDBOARD_SUGGEST_SEND_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_SENT_DESCRIPTOR,
	SOUNDBOARD_TRIM_HINT_DESCRIPTOR,
	SOUNDBOARD_VOLUME_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardLibrary from '@app/features/tetatet/soundboard/state/SoundboardLibrary';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Input} from '@app/features/ui/components/form/FormInput';
import {Slider} from '@app/features/ui/components/Slider';
import {Spinner} from '@app/features/ui/components/Spinner';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {Popout} from '@app/features/ui/popover/PopoverPopout';
import {AudioWaveform, computePeaks} from '@app/features/voice/components/AudioWaveform';
import {resolveAudioContextConstructor} from '@app/features/voice/engine/VoiceSharedAudioContext';
import {
	SOUNDBOARD_MAX_DURATION_MS,
	SOUNDBOARD_MIN_DURATION_MS,
	SOUNDBOARD_NAME_MAX_LENGTH,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {useLingui} from '@lingui/react/macro';
import {PlayIcon, SmileyIcon, StopIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useId, useMemo, useRef, useState, useSyncExternalStore} from 'react';

const logger = new Logger('SoundboardEditorModal');

const MAX_SECONDS = SOUNDBOARD_MAX_DURATION_MS / 1000;
const MIN_SECONDS = SOUNDBOARD_MIN_DURATION_MS / 1000;
const PEAK_BIN_COUNT = 600;

const ERROR_DESCRIPTORS = {
	unreadable: SOUNDBOARD_FILE_UNREADABLE_DESCRIPTOR,
	not_audio: SOUNDBOARD_FILE_NOT_AUDIO_DESCRIPTOR,
	too_large: SOUNDBOARD_FILE_TOO_LARGE_DESCRIPTOR,
	empty: SOUNDBOARD_FILE_EMPTY_DESCRIPTOR,
	silent: SOUNDBOARD_FILE_SILENT_DESCRIPTOR,
	duration: SOUNDBOARD_DURATION_RANGE_DESCRIPTOR,
	max_sounds: SOUNDBOARD_MAX_SOUNDS_DESCRIPTOR,
	permission: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	save_failed: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
} satisfies Record<SoundboardEditorErrorKey, unknown>;

export type SoundboardEditorTarget =
	| {kind: 'personal'}
	| {kind: 'guild'; guildId: string}
	| {kind: 'suggestion'; guildId: string; channelId: string};

function targetDepsFor(target: SoundboardEditorTarget) {
	switch (target.kind) {
		case 'guild':
			return createGuildEditorDeps(target.guildId);
		case 'suggestion':
			return createSuggestionEditorDeps(target.guildId, target.channelId);
		default:
			return {upload: uploadSoundboardSound, library: SoundboardLibrary};
	}
}

function createFlow(target: SoundboardEditorTarget): SoundboardEditorFlow {
	const targetDeps = targetDepsFor(target);
	return new SoundboardEditorFlow({
		decode: (file) => decodeSoundboardSource(file),
		render: renderSoundboardClip,
		createPreviewPlayer: () => createBrowserPreviewPlayer(resolveAudioContextConstructor),
		...targetDeps,
	});
}

const SoundboardEditorModal: React.FC<{target: SoundboardEditorTarget}> = observer(({target}) => {
	const {i18n} = useLingui();
	const flowRef = useRef<SoundboardEditorFlow | null>(null);
	flowRef.current ??= createFlow(target);
	const flow = flowRef.current;
	const view = useSyncExternalStore(flow.subscribe, flow.getSnapshot);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const emojiValueId = useId();
	const dragDepthRef = useRef(0);
	const [dragging, setDragging] = useState(false);
	const [playhead, setPlayhead] = useState<number | null>(null);
	const reducedMotion = Accessibility.useReducedMotion;
	const isSuggestion = target.kind === 'suggestion';

	useEffect(() => () => flow.dispose(), [flow]);

	useEffect(() => {
		if (!view.previewing) {
			setPlayhead(null);
			return;
		}
		const stop = startPlayheadLoop({
			getElapsed: () => flow.getPreviewElapsedSeconds(),
			startSeconds: view.startSeconds,
			endSeconds: view.endSeconds,
			onFrame: (seconds) => setPlayhead(seconds),
			reducedMotion,
		});
		return () => {
			stop();
			setPlayhead(null);
		};
	}, [flow, view.previewing, view.startSeconds, view.endSeconds, reducedMotion]);

	const peaks = useMemo(
		() => (view.source ? computePeaks(toPeaksBuffer(view.source), PEAK_BIN_COUNT) : null),
		[view.source],
	);
	const totalDuration = view.source ? (view.source.channels[0]?.length ?? 0) / view.source.sampleRate : 0;
	const selection = Math.max(0, view.endSeconds - view.startSeconds);
	const selectionInvalid = selection < MIN_SECONDS || selection > MAX_SECONDS + 0.001;
	const busy = view.state === 'decoding' || view.state === 'saving';
	const trimmedName = view.name.trim();
	const canSubmit = view.source !== null && !busy && !selectionInvalid && trimmedName.length > 0;

	const formatSeconds = (value: number) =>
		getCachedNumberFormat(i18n.locale, {
			style: 'unit',
			unit: 'second',
			unitDisplay: 'narrow',
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		}).format(Math.max(0, value));

	const maxSizeText = getCachedNumberFormat(i18n.locale, {
		style: 'unit',
		unit: 'megabyte',
		unitDisplay: 'short',
	}).format(SOUNDBOARD_MAX_SOURCE_BYTES / (1024 * 1024));

	const startFile = (file: File) => {
		void flow.selectFile(file).catch((error) => logger.warn('Failed to select file', {error}));
	};

	const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
		if (busy || !dragCarriesFiles(event.dataTransfer)) return;
		event.preventDefault();
		dragDepthRef.current += 1;
		setDragging(true);
	};

	const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
		if (busy || !dragCarriesFiles(event.dataTransfer)) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'copy';
	};

	const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
		if (!dragCarriesFiles(event.dataTransfer)) return;
		dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
		if (dragDepthRef.current === 0) setDragging(false);
	};

	const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
		if (!dragCarriesFiles(event.dataTransfer)) return;
		event.preventDefault();
		dragDepthRef.current = 0;
		setDragging(false);
		if (busy) return;
		const file = pickDroppedFile(event.dataTransfer);
		if (file) startFile(file);
	};

	const handleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = '';
		if (file) startFile(file);
	};

	const close = () => ModalCommands.popByType(SoundboardEditorModal);

	const handleSave = async () => {
		await flow.save();
		if (flow.getSnapshot().saved) {
			if (isSuggestion)
				ToastCommands.createToast({type: 'success', children: i18n._(SOUNDBOARD_SUGGESTION_SENT_DESCRIPTOR)});
			close();
		}
	};

	let body: React.ReactNode;
	if (!view.source) {
		body =
			view.state === 'decoding' ? (
				<div className={styles.spinnerWrap} data-flx="tetatet.soundboard.editor.spinner-wrap">
					<Spinner data-flx="tetatet.soundboard.editor.spinner" />
				</div>
			) : null;
	} else {
		body = (
			<>
				<AudioWaveform
					peaks={peaks}
					durationSeconds={totalDuration}
					playheadSeconds={playhead}
					startSeconds={view.startSeconds}
					endSeconds={view.endSeconds}
					minSelectionSeconds={MIN_SECONDS}
					maxSelectionSeconds={MAX_SECONDS}
					onSelectionChange={(next) => flow.setTrim(next.startSeconds, next.endSeconds)}
					data-flx="tetatet.soundboard.editor.waveform"
				/>
				<div className={styles.meta} data-flx="tetatet.soundboard.editor.meta">
					<span data-flx="tetatet.soundboard.editor.selection">{formatSeconds(selection)}</span>
					<span data-flx="tetatet.soundboard.editor.range">
						{formatSeconds(view.startSeconds)} → {formatSeconds(view.endSeconds)}
					</span>
				</div>
				<p className={styles.helpText} data-flx="tetatet.soundboard.editor.hint">
					{i18n._(SOUNDBOARD_TRIM_HINT_DESCRIPTOR)}
				</p>
				<div data-flx="tetatet.soundboard.editor.gain">
					<div className={styles.fieldLabel} data-flx="tetatet.soundboard.editor.gain-label">
						<span data-flx="tetatet.soundboard.editor.gain-label-text">{i18n._(SOUNDBOARD_VOLUME_DESCRIPTOR)}</span>
						<span data-flx="tetatet.soundboard.editor.gain-value">
							{`${view.gainDb > 0 ? '+' : ''}${view.gainDb.toFixed(1)} dB`}
						</span>
					</div>
					<Slider
						defaultValue={view.gainDb}
						factoryDefaultValue={0}
						minValue={-12}
						maxValue={12}
						step={0.5}
						value={view.gainDb}
						ariaLabel={i18n._(SOUNDBOARD_VOLUME_DESCRIPTOR)}
						onValueChange={(value) => flow.setGain(value)}
						data-flx="tetatet.soundboard.editor.gain-slider"
					/>
				</div>
				<Input
					label={i18n._(SOUNDBOARD_NAME_DESCRIPTOR)}
					value={view.name}
					maxLength={SOUNDBOARD_NAME_MAX_LENGTH}
					autoComplete="off"
					onChange={(event) => flow.setName(event.target.value)}
					data-flx="tetatet.soundboard.editor.name-input"
				/>
				<div data-flx="tetatet.soundboard.editor.emoji-field">
					<div className={styles.fieldLabel} data-flx="tetatet.soundboard.editor.emoji-label">
						<span data-flx="tetatet.soundboard.editor.emoji-label-text">{i18n._(SOUNDBOARD_EMOJI_DESCRIPTOR)}</span>
					</div>
					<div className={styles.emojiRow} data-flx="tetatet.soundboard.editor.emoji-row">
						<Popout
							position="bottom-start"
							render={({onClose}) => (
								<ExpressionPickerPopout
									onEmojiSelect={(picked) => {
										const value = soundboardEmojiFromPicker(picked);
										if (value) flow.setEmoji(value);
									}}
									onClose={onClose}
									visibleTabs={['emojis']}
									data-flx="tetatet.soundboard.editor.emoji-picker-popout"
								/>
							)}
							data-flx="tetatet.soundboard.editor.emoji-popout"
						>
							<FocusRing offset={-2} data-flx="tetatet.soundboard.editor.emoji-focus-ring">
								<button
									type="button"
									className={styles.emojiButton}
									aria-label={i18n._(SOUNDBOARD_PICK_EMOJI_DESCRIPTOR)}
									aria-describedby={view.emoji ? emojiValueId : undefined}
									data-flx="tetatet.soundboard.editor.emoji-button"
								>
									{view.emoji ? (
										<span id={emojiValueId} data-flx="tetatet.soundboard.editor.emoji-value">
											{view.emoji}
										</span>
									) : (
										<SmileyIcon size={20} data-flx="tetatet.soundboard.editor.emoji-icon" />
									)}
								</button>
							</FocusRing>
						</Popout>
						{view.emoji ? (
							<Button
								variant="secondary"
								small
								onClick={() => flow.setEmoji('')}
								data-flx="tetatet.soundboard.editor.emoji-clear-button"
							>
								{i18n._(SOUNDBOARD_CLEAR_EMOJI_DESCRIPTOR)}
							</Button>
						) : null}
					</div>
				</div>
				<div data-flx="tetatet.soundboard.editor.preview-row">
					<Button
						variant="secondary"
						small
						disabled={busy || (selectionInvalid && !view.previewing)}
						onClick={() => (view.previewing ? flow.stopPreview() : void flow.preview())}
						data-flx="tetatet.soundboard.editor.preview-button"
					>
						<span className={styles.playButton} data-flx="tetatet.soundboard.editor.preview-label">
							{view.previewing ? (
								<StopIcon size={14} weight="fill" data-flx="tetatet.soundboard.editor.stop-icon" />
							) : (
								<PlayIcon size={14} weight="fill" data-flx="tetatet.soundboard.editor.preview-icon" />
							)}
							<span data-flx="tetatet.soundboard.editor.preview-text">
								{view.previewing ? i18n._(SOUNDBOARD_STOP_PREVIEW_DESCRIPTOR) : i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR)}
							</span>
						</span>
					</Button>
				</div>
			</>
		);
	}

	return (
		<Modal.Root size="small" centered data-flx="tetatet.soundboard.editor.modal-root">
			<Modal.Header
				title={i18n._(isSuggestion ? SOUNDBOARD_SUGGEST_EDITOR_TITLE_DESCRIPTOR : SOUNDBOARD_NEW_SOUND_DESCRIPTOR)}
				onClose={close}
				data-flx="tetatet.soundboard.editor.modal-header"
			/>
			<Modal.Content padding="default" data-flx="tetatet.soundboard.editor.modal-content">
				{/* biome-ignore lint/a11y/noStaticElementInteractions: drag and drop is a pointer shortcut; the choose button stays the keyboard and screen reader path */}
				<div
					className={clsx(styles.body, styles.dropZone, dragging && styles.dropZoneActive)}
					onDragEnter={handleDragEnter}
					onDragOver={handleDragOver}
					onDragLeave={handleDragLeave}
					onDrop={handleDrop}
					data-dragging={dragging || undefined}
					data-flx="tetatet.soundboard.editor.body"
				>
					<input
						ref={fileInputRef}
						type="file"
						accept="audio/*"
						className={styles.hiddenInput}
						onChange={handleFile}
						data-flx="tetatet.soundboard.editor.file-input"
					/>
					<div className={styles.meta} data-flx="tetatet.soundboard.editor.file-row">
						<span className={styles.fileName} data-flx="tetatet.soundboard.editor.file-name">
							{view.fileName ?? ''}
						</span>
						<Button
							variant="secondary"
							small
							disabled={busy}
							onClick={() => fileInputRef.current?.click()}
							data-flx="tetatet.soundboard.editor.choose-file-button"
						>
							{i18n._(SOUNDBOARD_CHOOSE_FILE_DESCRIPTOR)}
						</Button>
					</div>
					<p className={styles.dropHint} role="status" data-flx="tetatet.soundboard.editor.drop-hint">
						{dragging ? i18n._(SOUNDBOARD_DROP_ACTIVE_DESCRIPTOR) : i18n._(SOUNDBOARD_DROP_HINT_DESCRIPTOR)}
					</p>
					{body}
					<p
						className={selectionInvalid && view.source ? styles.errorText : styles.helpText}
						data-flx="tetatet.soundboard.editor.limits"
					>
						{i18n._(SOUNDBOARD_LIMITS_HINT_DESCRIPTOR, {
							maxSize: maxSizeText,
							minSeconds: MIN_SECONDS,
							maxSeconds: MAX_SECONDS,
						})}
					</p>
					{view.errorKey ? (
						<p className={styles.errorText} role="alert" data-flx="tetatet.soundboard.editor.error">
							{i18n._(view.errorMessage ?? ERROR_DESCRIPTORS[view.errorKey], {maxSize: maxSizeText})}
						</p>
					) : null}
				</div>
			</Modal.Content>
			<Modal.Footer data-flx="tetatet.soundboard.editor.modal-footer">
				<Button variant="secondary" onClick={close} data-flx="tetatet.soundboard.editor.cancel-button">
					{i18n._(CANCEL_DESCRIPTOR)}
				</Button>
				<Button
					variant="primary"
					onClick={() => void handleSave()}
					disabled={!canSubmit}
					submitting={view.state === 'saving'}
					data-flx="tetatet.soundboard.editor.save-button"
				>
					{view.state === 'saving'
						? i18n._(SOUNDBOARD_SAVING_DESCRIPTOR)
						: i18n._(isSuggestion ? SOUNDBOARD_SUGGEST_SEND_DESCRIPTOR : SOUNDBOARD_SAVE_DESCRIPTOR)}
				</Button>
			</Modal.Footer>
		</Modal.Root>
	);
});

SoundboardEditorModal.displayName = 'SoundboardEditorModal';

export function openSoundboardEditorModal(target: SoundboardEditorTarget = {kind: 'personal'}): void {
	ModalCommands.push(
		ModalCommands.modal(() => (
			<SoundboardEditorModal target={target} data-flx="tetatet.soundboard.editor.open.soundboard-editor-modal" />
		)),
	);
}
