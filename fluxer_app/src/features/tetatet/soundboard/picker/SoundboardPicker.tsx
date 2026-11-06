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
import {openSoundboardMySuggestionsModal} from '@app/features/tetatet/soundboard/picker/SoundboardMySuggestionsModal';
import styles from '@app/features/tetatet/soundboard/picker/SoundboardPicker.module.css';
import {loadSoundboardPickerPolicy} from '@app/features/tetatet/soundboard/picker/SoundboardPickerLoad';
import {SOUNDBOARD_PICKER_POPOUT_KEY} from '@app/features/tetatet/soundboard/picker/SoundboardPickerPopout';
import {
	buildPickerSections,
	type ChannelPickerResponse,
	mergeRecentPlays,
	type PickerSectionKey,
	pickerEntryUrl,
	pickerFooterActions,
	pickerResponseFor,
	pickerView,
} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSections';
import {playSoundboardSound} from '@app/features/tetatet/soundboard/picker/SoundboardPlayFlow';
import {openSoundboardRecentlyHeardModal} from '@app/features/tetatet/soundboard/picker/SoundboardRecentlyHeardModal';
import {
	attachSearchEscapeClear,
	createCoalescedTrigger,
	createLatestRequestGate,
	fetchLatest,
	occupiedPinSlots,
	pinKindForSection,
	pinMoveDelta,
	type SoundMenuItem,
	shouldRefetchOnRevision,
	soundMenuItems,
} from '@app/features/tetatet/soundboard/picker/SoundboardSoundActions';
import {setSoundboardSheetOpen} from '@app/features/tetatet/soundboard/picker/SoundboardToggle';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {openSoundboardSoundReport} from '@app/features/tetatet/soundboard/report/SoundboardReport';
import {
	SOUNDBOARD_ADD_SOUND_DESCRIPTOR,
	SOUNDBOARD_ADD_TO_FAVORITES_DESCRIPTOR,
	SOUNDBOARD_DELETE_CONFIRM_DESCRIPTOR,
	SOUNDBOARD_DELETE_DESCRIPTOR,
	SOUNDBOARD_EMPTY_DESCRIPTOR,
	SOUNDBOARD_FAVORITES_DESCRIPTOR,
	SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_MOVE_LEFT_DESCRIPTOR,
	SOUNDBOARD_MOVE_RIGHT_DESCRIPTOR,
	SOUNDBOARD_MUTE_SOUND_FOR_ME_DESCRIPTOR,
	SOUNDBOARD_NO_MATCHES_DESCRIPTOR,
	SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR,
	SOUNDBOARD_PICKER_COMMUNITY_SECTION_DESCRIPTOR,
	SOUNDBOARD_PIN_DESCRIPTOR,
	SOUNDBOARD_PINNED_DESCRIPTOR,
	SOUNDBOARD_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_REMOVE_FROM_FAVORITES_DESCRIPTOR,
	SOUNDBOARD_RENAME_DESCRIPTOR,
	SOUNDBOARD_REPORT_HEARD_SOUND_TITLE_DESCRIPTOR,
	SOUNDBOARD_REPORT_SOUND_ACTION_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SEARCH_ARIA_LABEL_DESCRIPTOR,
	SOUNDBOARD_SEARCH_CLEAR_DESCRIPTOR,
	SOUNDBOARD_SEARCH_PLACEHOLDER_DESCRIPTOR,
	SOUNDBOARD_SORT_LABEL_DESCRIPTOR,
	SOUNDBOARD_SORT_RECENT_DESCRIPTOR,
	SOUNDBOARD_SORT_TRENDING_DESCRIPTOR,
	SOUNDBOARD_SUGGEST_SOUND_DESCRIPTOR,
	SOUNDBOARD_UNMUTE_SOUND_DESCRIPTOR,
	SOUNDBOARD_UNPIN_DESCRIPTOR,
	SOUNDBOARD_USER_VOLUME_DESCRIPTOR,
	SOUNDBOARD_YOUR_SOUNDS_DESCRIPTOR,
	SOUNDBOARD_YOUR_SUGGESTIONS_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import SoundboardLibrary from '@app/features/tetatet/soundboard/state/SoundboardLibrary';
import SoundboardListenerPrefs from '@app/features/tetatet/soundboard/state/SoundboardListenerPrefs';
import SoundboardPickerState from '@app/features/tetatet/soundboard/state/SoundboardPickerState';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import {startSoundboardSessionSync} from '@app/features/tetatet/soundboard/state/SoundboardSessionSync';
import SoundboardUserState from '@app/features/tetatet/soundboard/state/SoundboardUserState';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as PopoutCommands from '@app/features/ui/commands/PopoutCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Slider} from '@app/features/ui/components/Slider';
import {Spinner} from '@app/features/ui/components/Spinner';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import Users from '@app/features/user/state/Users';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {
	SOUNDBOARD_DEFAULT_VOLUME,
	SOUNDBOARD_DM_PIN_SCOPE,
	SOUNDBOARD_MAX_VOLUME,
	SOUNDBOARD_MIN_VOLUME,
	SOUNDBOARD_NAME_MAX_LENGTH,
	type SoundboardPickerSort,
	SoundboardPickerSorts,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {
	SoundboardPickerResponse,
	SoundboardSoundEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {MessageDescriptor} from '@lingui/core';
import {useLingui} from '@lingui/react/macro';
import {DotsThreeIcon, PlusIcon, XIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {reaction} from 'mobx';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useRef, useState} from 'react';

const logger = new Logger('SoundboardPicker');

const LONG_PRESS_MS = 500;

const SECTION_LABELS = {
	pinned: SOUNDBOARD_PINNED_DESCRIPTOR,
	community: SOUNDBOARD_PICKER_COMMUNITY_SECTION_DESCRIPTOR,
	favorites: SOUNDBOARD_FAVORITES_DESCRIPTOR,
	personal: SOUNDBOARD_YOUR_SOUNDS_DESCRIPTOR,
} as const satisfies Record<PickerSectionKey, MessageDescriptor>;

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

function findInPicker(picker: SoundboardPickerResponse, id: string): SoundboardSoundEntry | undefined {
	for (const list of [picker.pinned, picker.community, picker.favorites, picker.personal]) {
		const found = list.find((candidate) => candidate.id === id);
		if (found) return found;
	}
	return undefined;
}

function closeSoundboardPicker(): void {
	PopoutCommands.close(SOUNDBOARD_PICKER_POPOUT_KEY);
	setSoundboardSheetOpen(false);
}

interface SoundTileProps {
	sound: SoundboardSoundEntry;
	section: PickerSectionKey;
	channelId: string | null;
	pinScope: string;
	onRefetchPicker?: () => Promise<SoundboardPickerResponse | null>;
	onStateChanged?: () => void;
}

const SoundTile = observer(({sound, section, channelId, pinScope, onRefetchPicker, onStateChanged}: SoundTileProps) => {
	const usesPickerUrl = section !== 'personal';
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
			if (outcome === 'played') SoundboardPickerState.noteLocalPlay(sound.id, SoundboardServerClock.serverNow());
			if (outcome === 'not_playable') await onRefetchPicker?.();
		})();
	};

	const resolvePickerUrl = useCallback(
		async (entry: SoundboardSoundEntry): Promise<string | null> => {
			const url = pickerEntryUrl(entry, SoundboardServerClock.serverNow());
			if (url) return url;
			const refreshed = await onRefetchPicker?.();
			const fresh = refreshed ? findInPicker(refreshed, entry.id) : undefined;
			return fresh ? pickerEntryUrl(fresh, SoundboardServerClock.serverNow()) : null;
		},
		[onRefetchPicker],
	);

	const scopePins = SoundboardUserState.pinsFor(pinScope);
	const pinSlot = scopePins.findIndex((slot) => slot?.id === sound.id);
	const occupiedSlots = occupiedPinSlots(scopePins);
	const pinPosition = pinSlot >= 0 ? occupiedSlots.indexOf(pinSlot) : -1;
	const menuItems = soundMenuItems({
		entry: sound,
		section,
		isFavorite: SoundboardUserState.isFavorite(sound.id),
		pinIndex: pinPosition >= 0 ? pinPosition : null,
		pinCount: occupiedSlots.length,
		pinsKnown: SoundboardUserState.pinsKnown(pinScope),
		isMuted: SoundboardListenerPrefs.isSoundMuted(sound.id),
		currentUserId: Users.currentUserId ?? '',
	});

	const runMenuItem = (item: SoundMenuItem): void => {
		setMenuOpen(false);
		const changed = async (action: Promise<void>): Promise<void> => {
			await action;
			onStateChanged?.();
		};
		switch (item) {
			case 'preview':
				void previewSound(sound, usesPickerUrl ? resolvePickerUrl : resolvePersonalUrl);
				break;
			case 'favorite':
			case 'unfavorite':
				void changed(SoundboardUserState.toggleFavorite(sound));
				break;
			case 'pin': {
				const kind = pinKindForSection(section);
				if (kind !== null) void changed(SoundboardUserState.pin(pinScope, {kind, id: sound.id}));
				break;
			}
			case 'unpin':
				void changed(SoundboardUserState.unpin(pinScope, pinSlot));
				break;
			case 'move_left':
			case 'move_right': {
				const delta = pinMoveDelta(scopePins, pinSlot, item === 'move_left' ? -1 : 1);
				if (delta !== null) void changed(SoundboardUserState.movePin(pinScope, pinSlot, delta));
				break;
			}
			case 'mute':
			case 'unmute':
				SoundboardListenerPrefs.toggleSoundMuted(sound.id);
				break;
			case 'rename':
				setDraft(sound.name);
				setRenaming(true);
				break;
			case 'delete':
				confirmDelete(
					sound,
					i18n._(SOUNDBOARD_DELETE_CONFIRM_DESCRIPTOR, {name: sound.name}),
					i18n._(SOUNDBOARD_DELETE_DESCRIPTOR),
					i18n._(CANCEL_DESCRIPTOR),
				);
				break;
			case 'report':
				closeSoundboardPicker();
				void openSoundboardSoundReport({soundId: sound.id, ...(channelId ? {channelId} : {})});
				break;
		}
	};

	const menuLabel = (item: SoundMenuItem): string => {
		switch (item) {
			case 'preview':
				return i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR);
			case 'favorite':
				return i18n._(SOUNDBOARD_ADD_TO_FAVORITES_DESCRIPTOR);
			case 'unfavorite':
				return i18n._(SOUNDBOARD_REMOVE_FROM_FAVORITES_DESCRIPTOR);
			case 'pin':
				return i18n._(SOUNDBOARD_PIN_DESCRIPTOR);
			case 'unpin':
				return i18n._(SOUNDBOARD_UNPIN_DESCRIPTOR);
			case 'move_left':
				return i18n._(SOUNDBOARD_MOVE_LEFT_DESCRIPTOR);
			case 'move_right':
				return i18n._(SOUNDBOARD_MOVE_RIGHT_DESCRIPTOR);
			case 'mute':
				return i18n._(SOUNDBOARD_MUTE_SOUND_FOR_ME_DESCRIPTOR);
			case 'unmute':
				return i18n._(SOUNDBOARD_UNMUTE_SOUND_DESCRIPTOR);
			case 'rename':
				return i18n._(SOUNDBOARD_RENAME_DESCRIPTOR);
			case 'delete':
				return i18n._(SOUNDBOARD_DELETE_DESCRIPTOR);
			case 'report':
				return i18n._(SOUNDBOARD_REPORT_SOUND_ACTION_DESCRIPTOR);
		}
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
						{sound.emoji ? (
							<span
								className={styles.tileEmoji}
								aria-hidden="true"
								data-flx="tetatet.soundboard.picker.soundboard-picker.sound-tile.tile-emoji"
							>
								{sound.emoji}
							</span>
						) : null}
						<span
							className={styles.tileName}
							title={sound.name}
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
					{menuItems.map((item) => (
						<button
							key={item}
							type="button"
							role="menuitem"
							className={clsx(styles.menuItem, item === 'delete' && styles.menuItemDanger)}
							onClick={() => runMenuItem(item)}
							data-flx={`tetatet.soundboard.picker.menu.${item}`}
						>
							{menuLabel(item)}
						</button>
					))}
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

	const refetchGate = useRef(createLatestRequestGate());

	const refetchPicker = useCallback(async (): Promise<SoundboardPickerResponse | null> => {
		if (!channelId) return null;
		try {
			const refreshed = await fetchLatest(
				refetchGate.current,
				() => fetchSoundboardPicker(channelId),
				(response) => {
					if (channelRef.current !== channelId) return;
					SoundboardUserState.applyScopePins(response.scope, response.pin_slots, response.pin_version);
					setStoredPicker({channelId, response});
				},
			);
			return channelRef.current === channelId ? refreshed : null;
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
			const token = refetchGate.current.begin();
			const result = await loadSoundboardPickerPolicy(channelId, {isGuild, sort: SoundboardListenerPrefs.pickerSort});
			if (result.stale) return;
			// A refetch that started after this load may have applied already; an older response must not overwrite it.
			const superseded = result.picker ? !refetchGate.current.accept(token) : refetchGate.current.isSuperseded(token);
			if (!superseded) {
				if (result.picker) {
					SoundboardUserState.applyScopePins(result.picker.scope, result.picker.pin_slots, result.picker.pin_version);
				}
				setStoredPicker(result.picker && channelId ? {channelId, response: result.picker} : null);
			}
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
		startSoundboardSessionSync();
		if (!SoundboardUserState.loaded) void SoundboardLibrary.load();
		void load(false);
		return () => SoundboardPickerState.invalidate();
	}, [load, connectionId]);

	const refetchCoalesced = useRef<ReturnType<typeof createCoalescedTrigger> | null>(null);
	useEffect(() => {
		const coalesced = createCoalescedTrigger(() => void refetchPicker());
		refetchCoalesced.current = coalesced;
		let previousEpoch = SoundboardUserState.epoch;
		let previousRevision = SoundboardUserState.revision;
		let previousResync = SoundboardUserState.pinsResync;
		const dispose = reaction(
			() => ({
				epoch: SoundboardUserState.epoch,
				revision: SoundboardUserState.revision,
				resync: SoundboardUserState.pinsResync,
			}),
			(current) => {
				const changed =
					current.epoch !== previousEpoch ||
					current.resync !== previousResync ||
					shouldRefetchOnRevision(previousRevision, current.revision, true);
				previousEpoch = current.epoch;
				previousRevision = current.revision;
				previousResync = current.resync;
				if (changed) coalesced.trigger();
			},
		);
		return () => {
			dispose();
			coalesced.cancel();
			refetchCoalesced.current = null;
		};
	}, [refetchPicker]);
	const onStateChanged = useCallback(() => refetchCoalesced.current?.trigger(), []);

	const sounds = SoundboardLibrary.sounds;
	const pinScope = pickerResponse?.scope ?? MediaEngine.guildId ?? SOUNDBOARD_DM_PIN_SCOPE;
	const sort = SoundboardListenerPrefs.pickerSort;
	const [query, setQuery] = useState('');
	const queryRef = useRef(query);
	queryRef.current = query;
	const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
	useEffect(() => {
		const win = rootEl?.ownerDocument.defaultView;
		if (!rootEl || !win) return;
		return attachSearchEscapeClear(win, {
			getQuery: () => queryRef.current,
			contains: (target) => target instanceof Node && rootEl.contains(target),
			clear: () => setQuery(''),
		});
	}, [rootEl]);
	const {sections, noMatches} = buildPickerSections(
		{
			pinned: pickerResponse?.pinned,
			community: pickerResponse?.community,
			favorites: pickerResponse?.favorites,
			personal: sounds,
		},
		{
			isGuild,
			personalAllowed: SoundboardPickerState.personalAllowed,
			query,
			sort,
			recent: mergeRecentPlays(pickerResponse?.recent, SoundboardPickerState.localRecent),
			playCounts: pickerResponse?.play_counts,
		},
	);
	const hasServerSounds =
		(pickerResponse?.pinned.length ?? 0) > 0 ||
		(pickerResponse?.community?.length ?? 0) > 0 ||
		(pickerResponse?.favorites.length ?? 0) > 0;
	const {view, personal: personalStatus} = pickerView({
		hasServerSounds,
		pickerFailed,
		personalAllowed: SoundboardPickerState.personalAllowed,
		libraryLoaded: SoundboardLibrary.loaded,
		libraryFailed: SoundboardLibrary.error !== null,
		personalCount: sounds.length,
	});

	// Receipt-based reporting does not depend on picker permission or load state, so the footer shows in every state.
	const footerActions = pickerFooterActions(pickerResponse, isGuild);
	const footerGuildId = MediaEngine.guildId;
	const footer = isSoundboardEnabled() ? (
		<div className={styles.footer} data-flx="tetatet.soundboard.picker.footer">
			{footerActions.suggest && footerGuildId && channelId ? (
				<button
					type="button"
					className={styles.footerAction}
					onClick={() => {
						closeSoundboardPicker();
						openSoundboardEditorModal({kind: 'suggestion', guildId: footerGuildId, channelId});
					}}
					data-flx="tetatet.soundboard.picker.suggest"
				>
					{i18n._(SOUNDBOARD_SUGGEST_SOUND_DESCRIPTOR)}
				</button>
			) : null}
			{footerActions.mine && footerGuildId ? (
				<button
					type="button"
					className={styles.footerAction}
					onClick={() => {
						closeSoundboardPicker();
						openSoundboardMySuggestionsModal(footerGuildId);
					}}
					data-flx="tetatet.soundboard.picker.my-suggestions"
				>
					{i18n._(SOUNDBOARD_YOUR_SUGGESTIONS_DESCRIPTOR)}
				</button>
			) : null}
			<button
				type="button"
				className={styles.footerAction}
				onClick={() => {
					closeSoundboardPicker();
					openSoundboardRecentlyHeardModal();
				}}
				data-flx="tetatet.soundboard.picker.report-heard"
			>
				{i18n._(SOUNDBOARD_REPORT_HEARD_SOUND_TITLE_DESCRIPTOR)}
			</button>
		</div>
	) : null;

	if (SoundboardPickerState.missingPermission) {
		return (
			<div className={styles.picker} data-flx="tetatet.soundboard.picker.root">
				<div className={styles.state} data-flx="tetatet.soundboard.picker.missing-permission">
					<p className={styles.stateText} data-flx="tetatet.soundboard.picker.soundboard-picker.state-text--3">
						{i18n._(SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR)}
					</p>
				</div>
				{footer}
			</div>
		);
	}

	if (view === 'error') {
		return (
			<div className={styles.picker} data-flx="tetatet.soundboard.picker.root">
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
				{footer}
			</div>
		);
	}

	if (view === 'loading') {
		return (
			<div className={styles.picker} data-flx="tetatet.soundboard.picker.root">
				<div className={styles.state} data-flx="tetatet.soundboard.picker.loading">
					<Spinner data-flx="tetatet.soundboard.picker.spinner" />
				</div>
				{footer}
			</div>
		);
	}

	return (
		<div ref={setRootEl} className={styles.picker} data-flx="tetatet.soundboard.picker.root">
			<div className={styles.header} data-flx="tetatet.soundboard.picker.header">
				<div className={styles.searchRow} data-flx="tetatet.soundboard.picker.search-row">
					<input
						type="search"
						className={styles.searchInput}
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key !== 'Escape') return;
							if (query !== '') {
								event.preventDefault();
								event.stopPropagation();
								event.nativeEvent.stopImmediatePropagation();
								setQuery('');
							} else {
								closeSoundboardPicker();
							}
						}}
						// biome-ignore lint/a11y/noAutofocus: opening the picker is a request to find a sound; the mobile sheet skips it so the keyboard stays closed
						autoFocus={!MobileLayout.platformMobileDetected}
						placeholder={i18n._(SOUNDBOARD_SEARCH_PLACEHOLDER_DESCRIPTOR)}
						aria-label={i18n._(SOUNDBOARD_SEARCH_ARIA_LABEL_DESCRIPTOR)}
						data-flx="tetatet.soundboard.picker.search-input"
					/>
					{query !== '' ? (
						<button
							type="button"
							className={styles.searchClear}
							onClick={() => setQuery('')}
							aria-label={i18n._(SOUNDBOARD_SEARCH_CLEAR_DESCRIPTOR)}
							data-flx="tetatet.soundboard.picker.search-clear"
						>
							<XIcon weight="bold" data-flx="tetatet.soundboard.picker.search-clear.icon" />
						</button>
					) : null}
				</div>
				<div
					className={styles.sortControl}
					role="group"
					aria-label={i18n._(SOUNDBOARD_SORT_LABEL_DESCRIPTOR)}
					data-flx="tetatet.soundboard.picker.sort-control"
				>
					{SoundboardPickerSorts.map((option: SoundboardPickerSort) => (
						<button
							key={option}
							type="button"
							className={clsx(styles.sortOption, option === sort && styles.sortOptionActive)}
							aria-pressed={option === sort}
							onClick={() => SoundboardListenerPrefs.setPickerSort(option)}
							data-flx={`tetatet.soundboard.picker.sort-${option}`}
						>
							{i18n._(option === 'recent' ? SOUNDBOARD_SORT_RECENT_DESCRIPTOR : SOUNDBOARD_SORT_TRENDING_DESCRIPTOR)}
						</button>
					))}
				</div>
			</div>
			<div className={styles.volumeRow} data-flx="tetatet.soundboard.picker.volume-row">
				<div className={styles.volumeHeader} data-flx="tetatet.soundboard.picker.volume-header">
					<span data-flx="tetatet.soundboard.picker.volume-label">{i18n._(SOUNDBOARD_USER_VOLUME_DESCRIPTOR)}</span>
					<span className={styles.volumeValue} data-flx="tetatet.soundboard.picker.volume-value">
						{SoundboardUserState.volume}%
					</span>
				</div>
				<Slider
					minValue={SOUNDBOARD_MIN_VOLUME}
					maxValue={SOUNDBOARD_MAX_VOLUME}
					step={5}
					value={SoundboardUserState.volume}
					defaultValue={SOUNDBOARD_DEFAULT_VOLUME}
					factoryDefaultValue={SOUNDBOARD_DEFAULT_VOLUME}
					ariaLabel={i18n._(SOUNDBOARD_USER_VOLUME_DESCRIPTOR)}
					onValueRender={(value) => `${value}%`}
					onValueChange={SoundboardUserState.setVolume}
					data-flx="tetatet.soundboard.picker.volume-slider"
				/>
			</div>
			{noMatches ? (
				<p className={styles.stateText} data-flx="tetatet.soundboard.picker.no-matches">
					{i18n._(SOUNDBOARD_NO_MATCHES_DESCRIPTOR)}
				</p>
			) : null}
			{sections.map((section) => (
				<section key={section.key} className={styles.section} data-flx="tetatet.soundboard.picker.section">
					<div className={styles.sectionHeader} data-flx="tetatet.soundboard.picker.soundboard-picker.section-header">
						{i18n._(SECTION_LABELS[section.key])}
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
									section={section.key}
									channelId={channelId}
									pinScope={pinScope}
									onRefetchPicker={refetchPicker}
									onStateChanged={onStateChanged}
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
				</section>
			))}
			{footer}
		</div>
	);
});

SoundboardPicker.displayName = 'SoundboardPicker';
