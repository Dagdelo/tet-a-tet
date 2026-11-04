// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {CANCEL_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {getCachedNumberFormat} from '@app/features/i18n/utils/IntlCache';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {uploadSoundboardSound} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {decodeSoundboardSource} from '@app/features/tetatet/soundboard/editor/SoundboardDecode';
import {
	createGuildEditorDeps,
	type SoundboardEditorErrorKey,
	SoundboardEditorFlow,
	type SoundboardPreviewPlayer,
} from '@app/features/tetatet/soundboard/editor/SoundboardEditorFlow';
import styles from '@app/features/tetatet/soundboard/editor/SoundboardEditorModal.module.css';
import {renderSoundboardClip, toPeaksBuffer} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {
	SOUNDBOARD_CHOOSE_FILE_DESCRIPTOR,
	SOUNDBOARD_DURATION_RANGE_DESCRIPTOR,
	SOUNDBOARD_EMOJI_DESCRIPTOR,
	SOUNDBOARD_FILE_UNREADABLE_DESCRIPTOR,
	SOUNDBOARD_MAX_SOUNDS_DESCRIPTOR,
	SOUNDBOARD_NAME_DESCRIPTOR,
	SOUNDBOARD_NEW_SOUND_DESCRIPTOR,
	SOUNDBOARD_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_SAVE_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SAVING_DESCRIPTOR,
	SOUNDBOARD_TRIM_HINT_DESCRIPTOR,
	SOUNDBOARD_VOLUME_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardLibrary from '@app/features/tetatet/soundboard/state/SoundboardLibrary';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {Input} from '@app/features/ui/components/form/FormInput';
import {Slider} from '@app/features/ui/components/Slider';
import {Spinner} from '@app/features/ui/components/Spinner';
import {AudioWaveform, computePeaks} from '@app/features/voice/components/AudioWaveform';
import {resolveAudioContextConstructor} from '@app/features/voice/engine/VoiceSharedAudioContext';
import {
	SOUNDBOARD_EMOJI_MAX_LENGTH,
	SOUNDBOARD_MAX_DURATION_MS,
	SOUNDBOARD_MIN_DURATION_MS,
	SOUNDBOARD_NAME_MAX_LENGTH,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {useLingui} from '@lingui/react/macro';
import {PlayIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useMemo, useRef, useSyncExternalStore} from 'react';

const logger = new Logger('SoundboardEditorModal');

const MAX_SECONDS = SOUNDBOARD_MAX_DURATION_MS / 1000;
const MIN_SECONDS = SOUNDBOARD_MIN_DURATION_MS / 1000;
const PEAK_BIN_COUNT = 600;

const ERROR_DESCRIPTORS = {
	unreadable: SOUNDBOARD_FILE_UNREADABLE_DESCRIPTOR,
	duration: SOUNDBOARD_DURATION_RANGE_DESCRIPTOR,
	max_sounds: SOUNDBOARD_MAX_SOUNDS_DESCRIPTOR,
	permission: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	save_failed: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
} satisfies Record<SoundboardEditorErrorKey, unknown>;

function createBrowserPreviewPlayer(): SoundboardPreviewPlayer {
	let context: AudioContext | null = null;
	let node: AudioBufferSourceNode | null = null;
	let finish: (() => void) | null = null;

	const stop = () => {
		const current = node;
		node = null;
		if (current) {
			current.onended = null;
			try {
				current.stop();
			} catch {}
			try {
				current.disconnect();
			} catch {}
		}
		const resolve = finish;
		finish = null;
		resolve?.();
	};

	return {
		async play(blob) {
			stop();
			const Ctor = resolveAudioContextConstructor();
			if (!Ctor) throw new Error('AudioContext is unavailable');
			context ??= new Ctor();
			const ctx = context;
			if (ctx.state === 'suspended') await ctx.resume();
			const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
			await new Promise<void>((resolve) => {
				const source = ctx.createBufferSource();
				source.buffer = decoded;
				source.connect(ctx.destination);
				source.onended = () => {
					if (node === source) stop();
				};
				node = source;
				finish = resolve;
				source.start();
			});
		},
		stop,
		dispose() {
			stop();
			const closing = context;
			context = null;
			if (closing) void closing.close().catch(() => {});
		},
	};
}

export type SoundboardEditorTarget = {kind: 'personal'} | {kind: 'guild'; guildId: string};

function createFlow(target: SoundboardEditorTarget): SoundboardEditorFlow {
	const targetDeps =
		target.kind === 'guild'
			? createGuildEditorDeps(target.guildId)
			: {upload: uploadSoundboardSound, library: SoundboardLibrary};
	return new SoundboardEditorFlow({
		decode: (file) => decodeSoundboardSource(file),
		render: renderSoundboardClip,
		createPreviewPlayer: createBrowserPreviewPlayer,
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

	useEffect(() => () => flow.dispose(), [flow]);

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

	const handleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = '';
		if (file) void flow.selectFile(file).catch((error) => logger.warn('Failed to select file', {error}));
	};

	const close = () => ModalCommands.popByType(SoundboardEditorModal);

	const handleSave = async () => {
		await flow.save();
		if (flow.getSnapshot().saved) close();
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
				<Input
					label={i18n._(SOUNDBOARD_EMOJI_DESCRIPTOR)}
					value={view.emoji}
					maxLength={SOUNDBOARD_EMOJI_MAX_LENGTH}
					autoComplete="off"
					onChange={(event) => flow.setEmoji(event.target.value)}
					data-flx="tetatet.soundboard.editor.emoji-input"
				/>
				<div data-flx="tetatet.soundboard.editor.preview-row">
					<Button
						variant="secondary"
						small
						disabled={busy || selectionInvalid}
						onClick={() => void flow.preview()}
						data-flx="tetatet.soundboard.editor.preview-button"
					>
						<span className={styles.playButton} data-flx="tetatet.soundboard.editor.preview-label">
							<PlayIcon size={14} weight="fill" data-flx="tetatet.soundboard.editor.preview-icon" />
							{i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR)}
						</span>
					</Button>
				</div>
			</>
		);
	}

	return (
		<Modal.Root size="small" centered data-flx="tetatet.soundboard.editor.modal-root">
			<Modal.Header
				title={i18n._(SOUNDBOARD_NEW_SOUND_DESCRIPTOR)}
				onClose={close}
				data-flx="tetatet.soundboard.editor.modal-header"
			/>
			<Modal.Content padding="default" data-flx="tetatet.soundboard.editor.modal-content">
				<div className={styles.body} data-flx="tetatet.soundboard.editor.body">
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
					{body}
					{view.errorKey ? (
						<p className={styles.errorText} data-flx="tetatet.soundboard.editor.error">
							{i18n._(view.errorMessage ?? ERROR_DESCRIPTORS[view.errorKey])}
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
					{view.state === 'saving' ? i18n._(SOUNDBOARD_SAVING_DESCRIPTOR) : i18n._(SOUNDBOARD_SAVE_DESCRIPTOR)}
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
