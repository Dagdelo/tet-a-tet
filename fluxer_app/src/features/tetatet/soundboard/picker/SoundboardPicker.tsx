// SPDX-License-Identifier: AGPL-3.0-or-later

import {ConfirmModal} from '@app/features/app/components/dialogs/ConfirmModal';
import {
	CANCEL_DESCRIPTOR,
	TRY_AGAIN_DESCRIPTOR,
	TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR,
} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	deleteSoundboardSound,
	fetchSoundboardPicker,
	updateSoundboardSound,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {openSoundboardEditorModal} from '@app/features/tetatet/soundboard/editor/SoundboardEditorModal';
import styles from '@app/features/tetatet/soundboard/picker/SoundboardPicker.module.css';
import {loadSoundboardPickerPolicy} from '@app/features/tetatet/soundboard/picker/SoundboardPickerLoad';
import {
	buildPickerSections,
	type ChannelPickerResponse,
	pickerEntryUrl,
	pickerResponseFor,
	pickerView,
} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSections';
import {playSoundboardSound} from '@app/features/tetatet/soundboard/picker/SoundboardPlayFlow';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {
	SOUNDBOARD_ADD_SOUND_DESCRIPTOR,
	SOUNDBOARD_DEFAULT_SOUNDS_SECTION_DESCRIPTOR,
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
import type {
	SoundboardPickerResponse,
	SoundboardSoundEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {useLingui} from '@lingui/react/macro';
import {DotsThreeIcon, PlusIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {Fragment, useCallback, useEffect, useRef, useState} from 'react';

const logger = new Logger('SoundboardPicker');

const LONG_PRESS_MS = 500;

async function previewSound(
	sound: SoundboardSoundEntry,
	resolveUrl: (sound: SoundboardSoundEntry) => Promise<string | null>,
): Promise<void> {
	SoundboardPlaybackEngine.ensureContext();
	const url = await resolveUrl(sound);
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

const resolvePersonalUrl = (sound: SoundboardSoundEntry): Promise<string | null> => SoundboardLibrary.urlFor(sound.id);

interface SoundTileProps {
	sound: SoundboardSoundEntry;
	isDefault?: boolean;
	onRefetchPicker?: () => Promise<SoundboardPickerResponse | null>;
}

const SoundTile = observer(({sound, isDefault = false, onRefetchPicker}: SoundTileProps) => {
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
		void (async () => {
			const outcome = await playSoundboardSound(sound);
			if (isDefault && outcome === 'not_playable') await onRefetchPicker?.();
		})();
	};

	const resolveDefaultUrl = useCallback(
		async (entry: SoundboardSoundEntry): Promise<string | null> => {
			const url = pickerEntryUrl(entry, SoundboardServerClock.serverNow());
			if (url) return url;
			const refreshed = await onRefetchPicker?.();
			const fresh = refreshed?.defaults.find((candidate) => candidate.id === entry.id);
			return fresh ? pickerEntryUrl(fresh, SoundboardServerClock.serverNow()) : null;
		},
		[onRefetchPicker],
	);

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
							void previewSound(sound, isDefault ? resolveDefaultUrl : resolvePersonalUrl);
						}}
						data-flx="tetatet.soundboard.picker.menu.preview"
					>
						{i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR)}
					</button>
					{isDefault ? null : (
						<>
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
						</>
					)}
				</div>
			) : null}
		</div>
	);
});

SoundTile.displayName = 'SoundTile';

export const SoundboardPicker = observer(() => {
	const {i18n} = useLingui();
	const channelId = MediaEngine.channelId;
	const connectionId = MediaEngine.connectionId;
	const isGuild = MediaEngine.guildId !== null;
	// Keyed by channel so a switch to another call never renders or previews the previous call's sounds.
	const [storedPicker, setStoredPicker] = useState<ChannelPickerResponse | null>(null);
	const [pickerFailedFor, setPickerFailedFor] = useState<string | null>(null);
	const pickerResponse = pickerResponseFor(storedPicker, channelId);
	const pickerFailed = channelId !== null && pickerFailedFor === channelId;
	const channelRef = useRef(channelId);
	channelRef.current = channelId;

	const refetchPicker = useCallback(async (): Promise<SoundboardPickerResponse | null> => {
		if (!channelId) return null;
		try {
			const refreshed = await fetchSoundboardPicker(channelId);
			if (channelRef.current !== channelId) return null;
			setStoredPicker({channelId, response: refreshed});
			return refreshed;
		} catch (error) {
			logger.warn('Soundboard picker refetch failed', {error_name: error instanceof Error ? error.name : undefined});
			return null;
		}
	}, [channelId]);

	const load = useCallback(
		async (force: boolean) => {
			setPickerFailedFor(null);
			SoundboardPlaybackEngine.ensureContext();
			const library = SoundboardLibrary.load(force);
			const result = await loadSoundboardPickerPolicy(channelId, {isGuild});
			if (result.stale) return;
			setStoredPicker(result.picker && channelId ? {channelId, response: result.picker} : null);
			if (result.failed) {
				logger.warn('Soundboard picker load failed', {
					error_name: result.error instanceof Error ? result.error.name : undefined,
				});
				setPickerFailedFor(channelId);
			}
			await library;
		},
		[channelId, isGuild],
	);

	useEffect(() => {
		void load(false);
		return () => SoundboardPickerState.invalidate();
	}, [load, connectionId]);

	const sounds = SoundboardLibrary.sounds;
	const sections = buildPickerSections(
		{defaults: pickerResponse?.defaults, personal: sounds},
		{isGuild, personalAllowed: SoundboardPickerState.personalAllowed},
	);
	const {view, personal: personalStatus} = pickerView({
		hasDefaults: sections.some((section) => section.key === 'defaults'),
		pickerFailed,
		personalAllowed: SoundboardPickerState.personalAllowed,
		libraryLoaded: SoundboardLibrary.loaded,
		libraryFailed: SoundboardLibrary.error !== null,
		personalCount: sounds.length,
	});

	if (SoundboardPickerState.missingPermission) {
		return (
			<div className={styles.state} data-flx="tetatet.soundboard.picker.missing-permission">
				<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text--3">
					{i18n._(SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR)}
				</p>
			</div>
		);
	}

	if (view === 'error') {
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

	if (view === 'loading') {
		return (
			<div className={styles.state} data-flx="tetatet.soundboard.picker.loading">
				<Spinner data-flx="tetatet.soundboard.picker.spinner" />
			</div>
		);
	}

	return (
		<div className={styles.picker} data-flx="tetatet.soundboard.picker.root">
			{sections.map((section) => (
				<Fragment key={section.key}>
					<div className={styles.sectionHeader} data-flx="tetatet.soundboard.picker.soundboard-picker.section-header">
						{i18n._(
							section.key === 'defaults'
								? SOUNDBOARD_DEFAULT_SOUNDS_SECTION_DESCRIPTOR
								: SOUNDBOARD_YOUR_SOUNDS_DESCRIPTOR,
						)}
					</div>
					{section.disabled ? (
						<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text--4">
							{i18n._(SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR)}
						</p>
					) : null}
					{!section.disabled && section.key === 'personal' && personalStatus === 'loading' ? (
						<div className={styles.state} data-flx="tetatet.soundboard.picker.personal-loading">
							<Spinner data-flx="tetatet.soundboard.picker.personal-spinner" />
						</div>
					) : null}
					{!section.disabled && section.key === 'personal' && personalStatus === 'failed' ? (
						<div className={styles.state} data-flx="tetatet.soundboard.picker.personal-error">
							<p className={styles.stateText} data-flx="tetatet.soundboard.picker.personal-error.text">
								{i18n._(TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR)}
							</p>
							<button
								type="button"
								className={styles.retry}
								onClick={() => void SoundboardLibrary.load(true)}
								data-flx="tetatet.soundboard.picker.personal-retry"
							>
								{i18n._(TRY_AGAIN_DESCRIPTOR)}
							</button>
						</div>
					) : null}
					{!section.disabled &&
					section.key === 'personal' &&
					personalStatus === 'ready' &&
					section.sounds.length === 0 ? (
						<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text--2">
							{i18n._(SOUNDBOARD_EMPTY_DESCRIPTOR)}
						</p>
					) : null}
					{section.key === 'personal' && personalStatus !== 'ready' ? null : (
						<div className={styles.grid} data-flx="tetatet.soundboard.picker.soundboard-picker.grid">
							{section.sounds.map((sound) => (
								<SoundTile
									key={sound.id}
									sound={sound}
									isDefault={section.key === 'defaults'}
									onRefetchPicker={refetchPicker}
									data-flx="tetatet.soundboard.picker.sound-tile"
								/>
							))}
							{section.allowAdd ? (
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
							) : null}
						</div>
					)}
				</Fragment>
			))}
		</div>
	);
});

SoundboardPicker.displayName = 'SoundboardPicker';
