// SPDX-License-Identifier: AGPL-3.0-or-later

import {ConfirmModal} from '@app/features/app/components/dialogs/ConfirmModal';
import {
	CANCEL_DESCRIPTOR,
	TRY_AGAIN_DESCRIPTOR,
	TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR,
} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {deleteSoundboardSound, updateSoundboardSound} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {openSoundboardEditorModal} from '@app/features/tetatet/soundboard/editor/SoundboardEditorModal';
import styles from '@app/features/tetatet/soundboard/picker/SoundboardPicker.module.css';
import {loadSoundboardPickerPolicy} from '@app/features/tetatet/soundboard/picker/SoundboardPickerLoad';
import {playSoundboardSound} from '@app/features/tetatet/soundboard/picker/SoundboardPlayFlow';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {
	SOUNDBOARD_ADD_SOUND_DESCRIPTOR,
	SOUNDBOARD_DELETE_CONFIRM_DESCRIPTOR,
	SOUNDBOARD_DELETE_DESCRIPTOR,
	SOUNDBOARD_EMPTY_DESCRIPTOR,
	SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR,
	SOUNDBOARD_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_RENAME_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_YOUR_SOUNDS_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardLibrary from '@app/features/tetatet/soundboard/state/SoundboardLibrary';
import SoundboardPickerState from '@app/features/tetatet/soundboard/state/SoundboardPickerState';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Spinner} from '@app/features/ui/components/Spinner';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {SOUNDBOARD_NAME_MAX_LENGTH} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {useLingui} from '@lingui/react/macro';
import {DotsThreeIcon, PlusIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useRef, useState} from 'react';

const logger = new Logger('SoundboardPicker');

const LONG_PRESS_MS = 500;

async function previewSound(sound: SoundboardSoundEntry): Promise<void> {
	SoundboardPlaybackEngine.ensureContext();
	const url = await SoundboardLibrary.urlFor(sound.id);
	if (!url) return;
	await SoundboardPlaybackEngine.play({hash: sound.hash, url, issuedAt: SoundboardServerClock.serverNow()});
}

function confirmDelete(sound: SoundboardSoundEntry, title: string, deleteLabel: string, cancelLabel: string): void {
	ModalCommands.push(
		ModalCommands.modal(() => (
			<ConfirmModal
				title={title}
				description={sound.name}
				primaryText={deleteLabel}
				primaryVariant="danger"
				secondaryText={cancelLabel}
				onPrimary={async () => {
					await deleteSoundboardSound(sound.id);
					SoundboardLibrary.remove(sound.id);
				}}
				data-flx="tetatet.soundboard.picker.delete-confirm"
			/>
		)),
	);
}

interface SoundTileProps {
	sound: SoundboardSoundEntry;
}

const SoundTile = observer(({sound}: SoundTileProps) => {
	const {i18n} = useLingui();
	const [menuOpen, setMenuOpen] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [draft, setDraft] = useState(sound.name);
	const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const longPressed = useRef(false);

	useEffect(
		() => () => {
			if (pressTimer.current) clearTimeout(pressTimer.current);
		},
		[],
	);

	const cancelPress = useCallback(() => {
		if (pressTimer.current) {
			clearTimeout(pressTimer.current);
			pressTimer.current = null;
		}
	}, []);

	const commitRename = useCallback(async () => {
		const name = draft.trim();
		setRenaming(false);
		if (name.length === 0 || name === sound.name) return;
		try {
			SoundboardLibrary.replace(await updateSoundboardSound(sound.id, {name}));
		} catch (error) {
			logger.warn('Soundboard rename failed', {error_name: error instanceof Error ? error.name : undefined});
			ToastCommands.createToast({type: 'error', children: i18n._(SOUNDBOARD_SAVE_FAILED_DESCRIPTOR)});
		}
	}, [draft, sound.id, sound.name, i18n]);

	const handleClick = () => {
		if (longPressed.current) {
			longPressed.current = false;
			return;
		}
		void playSoundboardSound(sound);
	};

	return (
		<div className={styles.tileWrap} data-flx="tetatet.soundboard.picker.tile-wrap">
			{renaming ? (
				<input
					className={styles.renameInput}
					value={draft}
					maxLength={SOUNDBOARD_NAME_MAX_LENGTH}
					// biome-ignore lint/a11y/noAutofocus: the input appears only after the user chose Rename
					autoFocus
					onChange={(event) => setDraft(event.target.value)}
					onBlur={() => void commitRename()}
					onKeyDown={(event) => {
						if (event.key === 'Enter') void commitRename();
						else if (event.key === 'Escape') {
							setDraft(sound.name);
							setRenaming(false);
						}
					}}
					aria-label={i18n._(SOUNDBOARD_RENAME_DESCRIPTOR)}
					data-flx="tetatet.soundboard.picker.rename-input"
				/>
			) : (
				<div className={styles.tileRow} data-flx="tetatet.soundboard.picker.soundboard-picker.sound-tile.tile-row">
					<button
						type="button"
						className={styles.tile}
						onClick={handleClick}
						onContextMenu={(event) => {
							event.preventDefault();
							setMenuOpen((open) => !open);
						}}
						onTouchStart={() => {
							if (!MobileLayout.platformMobileDetected) return;
							longPressed.current = false;
							pressTimer.current = setTimeout(() => {
								longPressed.current = true;
								setMenuOpen(true);
							}, LONG_PRESS_MS);
						}}
						onTouchEnd={cancelPress}
						onTouchMove={cancelPress}
						onTouchCancel={cancelPress}
						data-flx="tetatet.soundboard.picker.tile"
					>
						<span
							className={styles.tileEmoji}
							aria-hidden="true"
							data-flx="tetatet.soundboard.picker.soundboard-picker.sound-tile.tile-emoji"
						>
							{sound.emoji ?? ''}
						</span>
						<span
							className={styles.tileName}
							data-flx="tetatet.soundboard.picker.soundboard-picker.sound-tile.tile-name"
						>
							{sound.name}
						</span>
					</button>
					<button
						type="button"
						className={styles.tileMore}
						onClick={() => setMenuOpen((open) => !open)}
						aria-expanded={menuOpen}
						aria-label={sound.name}
						data-flx="tetatet.soundboard.picker.tile-more"
					>
						<DotsThreeIcon weight="bold" data-flx="tetatet.soundboard.picker.tile-more.icon" />
					</button>
				</div>
			)}
			{menuOpen && !renaming ? (
				<div className={styles.menu} role="menu" data-flx="tetatet.soundboard.picker.menu">
					<button
						type="button"
						role="menuitem"
						className={styles.menuItem}
						onClick={() => {
							setMenuOpen(false);
							void previewSound(sound);
						}}
						data-flx="tetatet.soundboard.picker.menu.preview"
					>
						{i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR)}
					</button>
					<button
						type="button"
						role="menuitem"
						className={styles.menuItem}
						onClick={() => {
							setMenuOpen(false);
							setDraft(sound.name);
							setRenaming(true);
						}}
						data-flx="tetatet.soundboard.picker.menu.rename"
					>
						{i18n._(SOUNDBOARD_RENAME_DESCRIPTOR)}
					</button>
					<button
						type="button"
						role="menuitem"
						className={clsx(styles.menuItem, styles.menuItemDanger)}
						onClick={() => {
							setMenuOpen(false);
							confirmDelete(
								sound,
								i18n._(SOUNDBOARD_DELETE_CONFIRM_DESCRIPTOR, {name: sound.name}),
								i18n._(SOUNDBOARD_DELETE_DESCRIPTOR),
								i18n._(CANCEL_DESCRIPTOR),
							);
						}}
						data-flx="tetatet.soundboard.picker.menu.delete"
					>
						{i18n._(SOUNDBOARD_DELETE_DESCRIPTOR)}
					</button>
				</div>
			) : null}
		</div>
	);
});

SoundTile.displayName = 'SoundTile';

export const SoundboardPicker = observer(() => {
	const {i18n} = useLingui();
	const [pickerFailed, setPickerFailed] = useState(false);
	const channelId = MediaEngine.channelId;
	const connectionId = MediaEngine.connectionId;

	const load = useCallback(
		async (force: boolean) => {
			setPickerFailed(false);
			SoundboardPlaybackEngine.ensureContext();
			const library = SoundboardLibrary.load(force);
			const result = await loadSoundboardPickerPolicy(channelId);
			if (result.stale) return;
			if (result.failed) {
				logger.warn('Soundboard picker load failed', {
					error_name: result.error instanceof Error ? result.error.name : undefined,
				});
				setPickerFailed(true);
			}
			await library;
		},
		[channelId],
	);

	useEffect(() => {
		void load(false);
		return () => SoundboardPickerState.invalidate();
	}, [load, connectionId]);

	const sounds = SoundboardLibrary.sounds;
	const failed = SoundboardLibrary.error !== null || pickerFailed;

	if (SoundboardPickerState.missingPermission) {
		return (
			<div className={styles.state} data-flx="tetatet.soundboard.picker.missing-permission">
				<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text--3">
					{i18n._(SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR)}
				</p>
			</div>
		);
	}

	if (failed && sounds.length === 0) {
		return (
			<div className={styles.state} data-flx="tetatet.soundboard.picker.error">
				<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text">
					{i18n._(TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR)}
				</p>
				<button
					type="button"
					className={styles.retry}
					onClick={() => void load(true)}
					data-flx="tetatet.soundboard.picker.retry"
				>
					{i18n._(TRY_AGAIN_DESCRIPTOR)}
				</button>
			</div>
		);
	}

	if (!SoundboardLibrary.loaded) {
		return (
			<div className={styles.state} data-flx="tetatet.soundboard.picker.loading">
				<Spinner data-flx="tetatet.soundboard.picker.spinner" />
			</div>
		);
	}

	if (!SoundboardPickerState.personalAllowed) {
		return (
			<div className={styles.picker} data-flx="tetatet.soundboard.picker.root">
				<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text--4">
					{i18n._(SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR)}
				</p>
			</div>
		);
	}

	return (
		<div className={styles.picker} data-flx="tetatet.soundboard.picker.root">
			<div className={styles.sectionHeader} data-flx="tetatet.soundboard.picker.soundboard-picker.section-header">
				{i18n._(SOUNDBOARD_YOUR_SOUNDS_DESCRIPTOR)}
			</div>
			{sounds.length === 0 ? (
				<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text--2">
					{i18n._(SOUNDBOARD_EMPTY_DESCRIPTOR)}
				</p>
			) : null}
			<div className={styles.grid} data-flx="tetatet.soundboard.picker.soundboard-picker.grid">
				{sounds.map((sound) => (
					<SoundTile key={sound.id} sound={sound} data-flx="tetatet.soundboard.picker.sound-tile" />
				))}
				<button
					type="button"
					className={clsx(styles.tile, styles.addTile)}
					onClick={() => openSoundboardEditorModal()}
					data-flx="tetatet.soundboard.picker.add-tile"
				>
					<PlusIcon weight="bold" className={styles.addIcon} data-flx="tetatet.soundboard.picker.add-icon" />
					<span className={styles.tileName} data-flx="tetatet.soundboard.picker.soundboard-picker.tile-name">
						{i18n._(SOUNDBOARD_ADD_SOUND_DESCRIPTOR)}
					</span>
				</button>
			</div>
		</div>
	);
});

SoundboardPicker.displayName = 'SoundboardPicker';
