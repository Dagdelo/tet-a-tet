// SPDX-License-Identifier: AGPL-3.0-or-later

import {ConfirmModal} from '@app/features/app/components/dialogs/ConfirmModal';
import {CANCEL_DESCRIPTOR, TRY_AGAIN_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {getCachedNumberFormat} from '@app/features/i18n/utils/IntlCache';
import Permission from '@app/features/permissions/state/Permission';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	deleteGuildSound,
	toSoundboardError,
	updateGuildSound,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {openSoundboardEditorModal} from '@app/features/tetatet/soundboard/editor/SoundboardEditorModal';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {
	SOUNDBOARD_BLOCK_ACTION_DESCRIPTOR,
	SOUNDBOARD_BLOCKED_BADGE_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_EMPTY_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_LOAD_FAILED_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_SOUNDS_COUNT_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_SOUNDS_DESCRIPTOR,
	SOUNDBOARD_DEFAULT_BADGE_DESCRIPTOR,
	SOUNDBOARD_DEFAULT_SOUNDS_COUNT_DESCRIPTOR,
	SOUNDBOARD_DEFAULTS_EXPLANATION_DESCRIPTOR,
	SOUNDBOARD_DELETE_CONFIRM_DESCRIPTOR,
	SOUNDBOARD_DELETE_DESCRIPTOR,
	SOUNDBOARD_EMOJI_DESCRIPTOR,
	SOUNDBOARD_MAKE_DEFAULT_DESCRIPTOR,
	SOUNDBOARD_NAME_DESCRIPTOR,
	SOUNDBOARD_PREVIEW_DESCRIPTOR,
	SOUNDBOARD_REMOVE_FROM_DEFAULTS_DESCRIPTOR,
	SOUNDBOARD_RENAME_DESCRIPTOR,
	SOUNDBOARD_SAVE_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SOUND_BUSY_DESCRIPTOR,
	SOUNDBOARD_UNBLOCK_ACTION_DESCRIPTOR,
	SOUNDBOARD_UPLOAD_SOUND_DESCRIPTOR,
	SOUNDBOARD_UPLOADED_BY_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardBlocksSection, {
	type SoundboardBlocksController,
	useSoundboardBlocks,
} from '@app/features/tetatet/soundboard/settings/SoundboardBlocksSection';
import SoundboardPolicyForm from '@app/features/tetatet/soundboard/settings/SoundboardPolicyForm';
import {
	canEditGuildSound,
	getSoundboardSettingsAccess,
} from '@app/features/tetatet/soundboard/settings/SoundboardSettingsAccess';
import styles from '@app/features/tetatet/soundboard/settings/SoundboardSettingsTab.module.css';
import SoundboardSuggestionsSection from '@app/features/tetatet/soundboard/settings/SoundboardSuggestionsSection';
import SoundboardGuildSounds from '@app/features/tetatet/soundboard/state/SoundboardGuildSounds';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Input} from '@app/features/ui/components/form/FormInput';
import {Spinner} from '@app/features/ui/components/Spinner';
import Users from '@app/features/user/state/Users';
import {getNickname} from '@app/features/user/utils/NicknameUtils';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	SOUNDBOARD_EMOJI_MAX_LENGTH,
	SOUNDBOARD_MAX_DEFAULT_SOUNDS,
	SOUNDBOARD_MAX_GUILD_SOUNDS,
	SOUNDBOARD_NAME_MAX_LENGTH,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useEffect, useState} from 'react';

const logger = new Logger('SoundboardSettingsTab');

interface SoundRowProps {
	guildId: string;
	sound: SoundboardSoundEntry;
	canEdit: boolean;
	canToggleDefault: boolean;
	defaultsFull: boolean;
	blocks: SoundboardBlocksController | null;
	onError: (error: unknown) => void;
}

const SoundRow: React.FC<SoundRowProps> = observer(
	({guildId, sound, canEdit, canToggleDefault, defaultsFull, blocks, onError}) => {
		const {i18n} = useLingui();
		const [editing, setEditing] = useState(false);
		const [nameDraft, setNameDraft] = useState(sound.name);
		const [emojiDraft, setEmojiDraft] = useState(sound.emoji ?? '');
		const [busy, setBusy] = useState(false);

		const uploader = Users.getUser(sound.creator_id);
		const durationLabel = getCachedNumberFormat(i18n.locale, {
			style: 'unit',
			unit: 'second',
			unitDisplay: 'narrow',
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		}).format(sound.duration_ms / 1000);

		const startEditing = () => {
			setNameDraft(sound.name);
			setEmojiDraft(sound.emoji ?? '');
			setEditing(true);
		};

		const patch = async (body: {name?: string; emoji?: string | null; is_default?: boolean}) => {
			setBusy(true);
			try {
				SoundboardGuildSounds.upsert(guildId, await updateGuildSound(guildId, sound.id, body));
			} catch (error) {
				onError(error);
			} finally {
				setBusy(false);
			}
		};

		const commitEdit = async () => {
			const name = nameDraft.trim();
			const emoji = emojiDraft.trim();
			const body: {name?: string; emoji?: string | null} = {};
			if (name.length > 0 && name !== sound.name) body.name = name;
			if (emoji !== (sound.emoji ?? '')) body.emoji = emoji.length > 0 ? emoji : null;
			setEditing(false);
			if (Object.keys(body).length === 0) return;
			await patch(body);
		};

		const preview = async () => {
			SoundboardPlaybackEngine.ensureContext();
			try {
				const url = await SoundboardGuildSounds.urlFor(guildId, sound.id);
				if (!url) return;
				await SoundboardPlaybackEngine.play({hash: sound.hash, url, issuedAt: SoundboardServerClock.serverNow()});
			} catch (error) {
				logger.warn('Soundboard preview failed', {error_name: error instanceof Error ? error.name : undefined});
			}
		};

		const confirmDelete = () => {
			ModalCommands.push(
				ModalCommands.modal(() => (
					<ConfirmModal
						title={i18n._(SOUNDBOARD_DELETE_CONFIRM_DESCRIPTOR, {name: sound.name})}
						description={sound.name}
						primaryText={i18n._(SOUNDBOARD_DELETE_DESCRIPTOR)}
						primaryVariant="danger"
						secondaryText={i18n._(CANCEL_DESCRIPTOR)}
						onPrimary={async () => {
							try {
								await deleteGuildSound(guildId, sound.id);
								SoundboardGuildSounds.remove(guildId, sound.id);
							} catch (error) {
								onError(error);
							}
						}}
						data-flx="tetatet.soundboard.settings.delete-confirm"
					/>
				)),
			);
		};

		const makeDefaultDisabled = busy || (!sound.is_default && defaultsFull);
		const blocked = blocks?.blockedIds.has(sound.id) ?? false;

		return (
			<div className={styles.row} data-flx="tetatet.soundboard.settings.row">
				<span className={styles.emoji} aria-hidden="true" data-flx="tetatet.soundboard.settings.row-emoji">
					{sound.emoji ?? ''}
				</span>
				{editing ? (
					<div className={styles.editFields} data-flx="tetatet.soundboard.settings.row-edit-fields">
						<Input
							className={styles.editName}
							aria-label={i18n._(SOUNDBOARD_NAME_DESCRIPTOR)}
							value={nameDraft}
							maxLength={SOUNDBOARD_NAME_MAX_LENGTH}
							autoComplete="off"
							autoFocus
							onChange={(event) => setNameDraft(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === 'Enter') void commitEdit();
								else if (event.key === 'Escape') setEditing(false);
							}}
							data-flx="tetatet.soundboard.settings.row-name-input"
						/>
						<Input
							className={styles.editEmoji}
							aria-label={i18n._(SOUNDBOARD_EMOJI_DESCRIPTOR)}
							value={emojiDraft}
							maxLength={SOUNDBOARD_EMOJI_MAX_LENGTH}
							autoComplete="off"
							onChange={(event) => setEmojiDraft(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === 'Enter') void commitEdit();
								else if (event.key === 'Escape') setEditing(false);
							}}
							data-flx="tetatet.soundboard.settings.row-emoji-input"
						/>
					</div>
				) : (
					<div className={styles.info} data-flx="tetatet.soundboard.settings.row-info">
						<div className={styles.nameLine} data-flx="tetatet.soundboard.settings.row-name-line">
							<span className={styles.name} data-flx="tetatet.soundboard.settings.row-name">
								{sound.name}
							</span>
							{sound.is_default ? (
								<span className={styles.badge} data-flx="tetatet.soundboard.settings.row-default-badge">
									{i18n._(SOUNDBOARD_DEFAULT_BADGE_DESCRIPTOR)}
								</span>
							) : null}
							{blocked ? (
								<span className={styles.badge} data-flx="tetatet.soundboard.settings.row-blocked-badge">
									{i18n._(SOUNDBOARD_BLOCKED_BADGE_DESCRIPTOR)}
								</span>
							) : null}
						</div>
						<div className={styles.meta} data-flx="tetatet.soundboard.settings.row-meta">
							<span data-flx="tetatet.soundboard.settings.row-duration">{durationLabel}</span>
							{uploader ? (
								<span data-flx="tetatet.soundboard.settings.row-uploader">
									{i18n._(SOUNDBOARD_UPLOADED_BY_DESCRIPTOR, {name: getNickname(uploader, guildId)})}
								</span>
							) : null}
						</div>
					</div>
				)}
				<div className={styles.actions} data-flx="tetatet.soundboard.settings.row-actions">
					{editing ? (
						<>
							<Button
								variant="primary"
								small
								disabled={nameDraft.trim().length === 0}
								onClick={() => void commitEdit()}
								data-flx="tetatet.soundboard.settings.row-save"
							>
								{i18n._(SOUNDBOARD_SAVE_DESCRIPTOR)}
							</Button>
							<Button
								variant="secondary"
								small
								onClick={() => setEditing(false)}
								data-flx="tetatet.soundboard.settings.row-cancel"
							>
								{i18n._(CANCEL_DESCRIPTOR)}
							</Button>
						</>
					) : (
						<>
							<Button
								variant="secondary"
								small
								onClick={() => void preview()}
								data-flx="tetatet.soundboard.settings.row-preview"
							>
								{i18n._(SOUNDBOARD_PREVIEW_DESCRIPTOR)}
							</Button>
							{canToggleDefault ? (
								<Button
									variant="secondary"
									small
									disabled={makeDefaultDisabled}
									onClick={() => void patch({is_default: !sound.is_default})}
									data-flx="tetatet.soundboard.settings.row-toggle-default"
								>
									{sound.is_default
										? i18n._(SOUNDBOARD_REMOVE_FROM_DEFAULTS_DESCRIPTOR)
										: i18n._(SOUNDBOARD_MAKE_DEFAULT_DESCRIPTOR)}
								</Button>
							) : null}
							{blocks !== null && blocks.data !== null ? (
								<Button
									variant="secondary"
									small
									disabled={blocks.busyIds.has(sound.id)}
									onClick={() =>
										void (blocked
											? blocks.unblock(sound.id)
											: blocks.block({sound_id: sound.id, name: sound.name, owner_id: guildId}))
									}
									data-flx="tetatet.soundboard.settings.row-toggle-block"
								>
									{blocked ? i18n._(SOUNDBOARD_UNBLOCK_ACTION_DESCRIPTOR) : i18n._(SOUNDBOARD_BLOCK_ACTION_DESCRIPTOR)}
								</Button>
							) : null}
							{canEdit ? (
								<>
									<Button
										variant="secondary"
										small
										disabled={busy}
										onClick={startEditing}
										data-flx="tetatet.soundboard.settings.row-rename"
									>
										{i18n._(SOUNDBOARD_RENAME_DESCRIPTOR)}
									</Button>
									<Button
										variant="danger"
										small
										disabled={busy}
										onClick={confirmDelete}
										data-flx="tetatet.soundboard.settings.row-delete"
									>
										{i18n._(SOUNDBOARD_DELETE_DESCRIPTOR)}
									</Button>
								</>
							) : null}
						</>
					)}
				</div>
			</div>
		);
	},
);

SoundRow.displayName = 'SoundRow';

const SoundboardSettingsTab: React.FC<{guildId: string}> = observer(({guildId}) => {
	const {i18n} = useLingui();
	const canCreate = Permission.can(Permissions.CREATE_EXPRESSIONS, {guildId});
	const canManage = Permission.can(Permissions.MANAGE_EXPRESSIONS, {guildId});
	const canManageGuild = Permission.can(Permissions.MANAGE_GUILD, {guildId});
	const currentUserId = Users.currentUserId;
	const access = getSoundboardSettingsAccess({canCreate, canManage, canManageGuild});
	const blocks = useSoundboardBlocks(guildId, access.canBlock);

	useEffect(() => {
		void SoundboardGuildSounds.load(guildId, {force: true});
	}, [guildId]);

	const state = SoundboardGuildSounds.get(guildId);
	const count = state.sounds.length;
	const defaultsCount = SoundboardGuildSounds.defaultsCount(guildId);

	const handleSoundError = (error: unknown) => {
		const {code, status} = toSoundboardError(error);
		logger.warn('Soundboard sound action failed', {code: code ?? undefined, status: status ?? undefined});
		if (code === SoundboardErrorCodes.UNKNOWN_SOUND) {
			void SoundboardGuildSounds.load(guildId, {force: true});
			return;
		}
		let message = SOUNDBOARD_SAVE_FAILED_DESCRIPTOR;
		if (code === SoundboardErrorCodes.MAX_DEFAULTS) message = SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR;
		else if (code === SoundboardErrorCodes.MISSING_PERMISSION) {
			message = SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR;
		} else if (code === SoundboardErrorCodes.SOUND_BUSY) message = SOUNDBOARD_SOUND_BUSY_DESCRIPTOR;
		ToastCommands.error(i18n._(message));
	};

	let list: React.ReactNode;
	if (state.error !== null && state.sounds.length === 0) {
		list = (
			<div className={styles.state} data-flx="tetatet.soundboard.settings.error">
				<p className={styles.stateText} data-flx="tetatet.soundboard.settings.error-text">
					{i18n._(SOUNDBOARD_COMMUNITY_LOAD_FAILED_DESCRIPTOR)}
				</p>
				<Button
					variant="secondary"
					small
					onClick={() => void SoundboardGuildSounds.load(guildId, {force: true})}
					data-flx="tetatet.soundboard.settings.retry"
				>
					{i18n._(TRY_AGAIN_DESCRIPTOR)}
				</Button>
			</div>
		);
	} else if (!state.loaded) {
		list = (
			<div className={styles.spinnerWrap} data-flx="tetatet.soundboard.settings.loading">
				<Spinner data-flx="tetatet.soundboard.settings.spinner" />
			</div>
		);
	} else if (state.sounds.length === 0) {
		list = (
			<p className={styles.stateText} data-flx="tetatet.soundboard.settings.empty">
				{i18n._(SOUNDBOARD_COMMUNITY_EMPTY_DESCRIPTOR)}
			</p>
		);
	} else {
		list = (
			<div className={styles.list} data-flx="tetatet.soundboard.settings.list">
				{state.sounds.map((sound) => (
					<SoundRow
						key={sound.id}
						guildId={guildId}
						sound={sound}
						canEdit={canEditGuildSound({canCreate, canManage, currentUserId, creatorId: sound.creator_id})}
						canToggleDefault={access.canToggleDefaults}
						defaultsFull={defaultsCount >= SOUNDBOARD_MAX_DEFAULT_SOUNDS}
						blocks={access.canBlock ? blocks : null}
						onError={handleSoundError}
						data-flx="tetatet.soundboard.settings.sound-row"
					/>
				))}
			</div>
		);
	}

	return (
		<div className={styles.container} data-flx="tetatet.soundboard.settings.container">
			{access.canReviewSuggestions ? (
				<SoundboardSuggestionsSection
					guildId={guildId}
					canManage={canManage}
					data-flx="tetatet.soundboard.settings.soundboard-settings-tab.soundboard-suggestions-section"
				/>
			) : null}
			{access.showSounds ? (
				<div className={styles.section} data-flx="tetatet.soundboard.settings.sounds-section">
					<div className={styles.sectionHeader} data-flx="tetatet.soundboard.settings.sounds-header">
						<h3 className={styles.heading} data-flx="tetatet.soundboard.settings.sounds-heading">
							{i18n._(SOUNDBOARD_COMMUNITY_SOUNDS_DESCRIPTOR)}
						</h3>
						{access.canUpload ? (
							<Button
								variant="primary"
								small
								disabled={count >= SOUNDBOARD_MAX_GUILD_SOUNDS}
								onClick={() => openSoundboardEditorModal({kind: 'guild', guildId})}
								data-flx="tetatet.soundboard.settings.upload"
							>
								{i18n._(SOUNDBOARD_UPLOAD_SOUND_DESCRIPTOR)}
							</Button>
						) : null}
					</div>
					<div className={styles.counts} data-flx="tetatet.soundboard.settings.counts">
						<span data-flx="tetatet.soundboard.settings.sound-count">
							{i18n._(SOUNDBOARD_COMMUNITY_SOUNDS_COUNT_DESCRIPTOR, {count, max: SOUNDBOARD_MAX_GUILD_SOUNDS})}
						</span>
						<span data-flx="tetatet.soundboard.settings.default-count">
							{i18n._(SOUNDBOARD_DEFAULT_SOUNDS_COUNT_DESCRIPTOR, {
								count: defaultsCount,
								max: SOUNDBOARD_MAX_DEFAULT_SOUNDS,
							})}
						</span>
					</div>
					<p className={styles.helpText} data-flx="tetatet.soundboard.settings.defaults-explanation">
						{i18n._(SOUNDBOARD_DEFAULTS_EXPLANATION_DESCRIPTOR)}
					</p>
					{list}
				</div>
			) : null}
			{access.canBlock ? (
				<SoundboardBlocksSection
					guildId={guildId}
					blocks={blocks}
					data-flx="tetatet.soundboard.settings.soundboard-settings-tab.soundboard-blocks-section"
				/>
			) : null}
			{access.showPolicy ? (
				<SoundboardPolicyForm guildId={guildId} data-flx="tetatet.soundboard.settings.policy-form" />
			) : null}
		</div>
	);
});

SoundboardSettingsTab.displayName = 'SoundboardSettingsTab';

export default SoundboardSettingsTab;
