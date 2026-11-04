// SPDX-License-Identifier: AGPL-3.0-or-later

import {TRY_AGAIN_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {getCachedNumberFormat} from '@app/features/i18n/utils/IntlCache';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	blockGuildSound,
	fetchGuildSoundBlocks,
	toSoundboardError,
	unblockGuildSound,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {
	SOUNDBOARD_BLOCK_ACTION_DESCRIPTOR,
	SOUNDBOARD_BLOCKED_BADGE_DESCRIPTOR,
	SOUNDBOARD_BLOCKS_DESCRIPTION_DESCRIPTOR,
	SOUNDBOARD_BLOCKS_EMPTY_DESCRIPTOR,
	SOUNDBOARD_BLOCKS_LOAD_ERROR_DESCRIPTOR,
	SOUNDBOARD_BLOCKS_TITLE_DESCRIPTOR,
	SOUNDBOARD_FROM_ANOTHER_COMMUNITY_BADGE_DESCRIPTOR,
	SOUNDBOARD_LAST_PLAYED_BY_DESCRIPTOR,
	SOUNDBOARD_RECENT_EXTERNAL_EMPTY_DESCRIPTOR,
	SOUNDBOARD_RECENT_EXTERNAL_TITLE_DESCRIPTOR,
	SOUNDBOARD_UNBLOCK_ACTION_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {
	blockErrorOutcome,
	type SoundboardBlockSource,
	type SoundboardBlocksStatus,
	SoundboardBlocksSync,
	type SoundboardBlocksView,
} from '@app/features/tetatet/soundboard/settings/SoundboardBlocksModel';
import styles from '@app/features/tetatet/soundboard/settings/SoundboardSettingsTab.module.css';
import {Button} from '@app/features/ui/button/Button';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {Spinner} from '@app/features/ui/components/Spinner';
import Users from '@app/features/user/state/Users';
import {getNickname} from '@app/features/user/utils/NicknameUtils';
import type {
	SoundboardBlocksResponse,
	SoundboardExternalPlayEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useCallback, useEffect, useMemo, useState} from 'react';

const logger = new Logger('SoundboardBlocksSection');

const blocksApi = {
	fetch: fetchGuildSoundBlocks,
	block: blockGuildSound,
	unblock: unblockGuildSound,
	onLoadError: (error: unknown) =>
		logger.warn('Failed to load soundboard blocks', {status: toSoundboardError(error).status ?? undefined}),
};

export interface SoundboardBlocksController {
	status: SoundboardBlocksStatus;
	data: SoundboardBlocksResponse | null;
	blockedIds: ReadonlySet<string>;
	busyIds: ReadonlySet<string>;
	reload: () => Promise<void>;
	block: (source: SoundboardBlockSource) => Promise<void>;
	unblock: (soundId: string) => Promise<void>;
}

export function useSoundboardBlocks(guildId: string, enabled: boolean): SoundboardBlocksController {
	const {i18n} = useLingui();
	const [view, setView] = useState<SoundboardBlocksView>({guildId, status: 'loading', data: null});
	const [sync] = useState(() => new SoundboardBlocksSync(blocksApi, setView, guildId));
	const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
	const current = view.guildId === guildId;
	const status: SoundboardBlocksStatus = current ? view.status : 'loading';
	const data = current ? view.data : null;

	const reload = useCallback(() => sync.reload(), [sync]);

	useEffect(() => {
		sync.setGuild(guildId);
		setBusyIds(new Set());
		if (enabled) void sync.reload();
	}, [sync, guildId, enabled]);

	const setBusy = useCallback((soundId: string, busy: boolean) => {
		setBusyIds((previous) => {
			const next = new Set(previous);
			if (busy) next.add(soundId);
			else next.delete(soundId);
			return next;
		});
	}, []);

	const handleError = useCallback(
		(error: unknown) => {
			const {code} = toSoundboardError(error);
			logger.warn('Soundboard block action failed', {code: code ?? undefined});
			const outcome = blockErrorOutcome(code);
			if (outcome.kind === 'reload') {
				void sync.reload();
				return;
			}
			ToastCommands.error(i18n._(outcome.message));
		},
		[i18n, sync],
	);

	const mutate = useCallback(
		async (soundId: string, run: () => Promise<void>) => {
			const startGuild = sync.current.guildId;
			setBusy(soundId, true);
			try {
				await run();
			} catch (error) {
				if (sync.current.guildId === startGuild) handleError(error);
			} finally {
				setBusy(soundId, false);
			}
		},
		[sync, handleError, setBusy],
	);

	const block = useCallback(
		async (source: SoundboardBlockSource) => {
			const actorId = Users.currentUserId;
			if (actorId === null || actorId === undefined) return;
			await mutate(source.sound_id, () => sync.block(source, actorId, new Date().toISOString()));
		},
		[sync, mutate],
	);

	const unblock = useCallback((soundId: string) => mutate(soundId, () => sync.unblock(soundId)), [sync, mutate]);

	const blockedIds = useMemo<ReadonlySet<string>>(
		() => new Set(data?.blocked.map((entry) => entry.sound_id) ?? []),
		[data],
	);

	return {status, data, blockedIds, busyIds, reload, block, unblock};
}

function lastSenderName(sender: NonNullable<SoundboardExternalPlayEntry['last_sender']>, guildId: string): string {
	const user = Users.getUser(sender.id);
	if (user) return getNickname(user, guildId);
	return sender.global_name ?? sender.username;
}

const RecentRow: React.FC<{
	guildId: string;
	entry: SoundboardExternalPlayEntry;
	blocks: SoundboardBlocksController;
}> = observer(({guildId, entry, blocks}) => {
	const {i18n} = useLingui();
	const durationLabel = getCachedNumberFormat(i18n.locale, {
		style: 'unit',
		unit: 'second',
		unitDisplay: 'narrow',
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
	}).format(entry.duration_ms / 1000);
	const blocked = blocks.blockedIds.has(entry.sound_id);
	const busy = blocks.busyIds.has(entry.sound_id);

	return (
		<div className={styles.row} data-flx="tetatet.soundboard.settings.blocks.recent-row">
			<span className={styles.emoji} aria-hidden="true" data-flx="tetatet.soundboard.settings.blocks.recent-emoji">
				{entry.emoji ?? ''}
			</span>
			<div className={styles.info} data-flx="tetatet.soundboard.settings.blocks.recent-info">
				<div className={styles.nameLine} data-flx="tetatet.soundboard.settings.blocks.recent-name-line">
					<span className={styles.name} data-flx="tetatet.soundboard.settings.blocks.recent-name">
						{entry.name}
					</span>
					{blocked ? (
						<span className={styles.badge} data-flx="tetatet.soundboard.settings.blocks.recent-blocked-badge">
							{i18n._(SOUNDBOARD_BLOCKED_BADGE_DESCRIPTOR)}
						</span>
					) : null}
				</div>
				<div className={styles.meta} data-flx="tetatet.soundboard.settings.blocks.recent-meta">
					<span data-flx="tetatet.soundboard.settings.blocks.recent-duration">{durationLabel}</span>
					{entry.last_sender ? (
						<span data-flx="tetatet.soundboard.settings.blocks.recent-sender">
							{i18n._(SOUNDBOARD_LAST_PLAYED_BY_DESCRIPTOR, {name: lastSenderName(entry.last_sender, guildId)})}
						</span>
					) : null}
				</div>
			</div>
			<div className={styles.actions} data-flx="tetatet.soundboard.settings.blocks.recent-actions">
				<Button
					variant="secondary"
					small
					disabled={busy}
					onClick={() =>
						void (blocked
							? blocks.unblock(entry.sound_id)
							: blocks.block({sound_id: entry.sound_id, name: entry.name, owner_id: entry.owner_id}))
					}
					data-flx="tetatet.soundboard.settings.blocks.recent-toggle"
				>
					{blocked ? i18n._(SOUNDBOARD_UNBLOCK_ACTION_DESCRIPTOR) : i18n._(SOUNDBOARD_BLOCK_ACTION_DESCRIPTOR)}
				</Button>
			</div>
		</div>
	);
});

RecentRow.displayName = 'RecentRow';

const SoundboardBlocksSection: React.FC<{guildId: string; blocks: SoundboardBlocksController}> = observer(
	({guildId, blocks}) => {
		const {i18n} = useLingui();
		const {status, data} = blocks;

		let body: React.ReactNode;
		if (status === 'error' && data === null) {
			body = (
				<div className={styles.state} data-flx="tetatet.soundboard.settings.blocks.error">
					<p className={styles.stateText} data-flx="tetatet.soundboard.settings.blocks.error-text">
						{i18n._(SOUNDBOARD_BLOCKS_LOAD_ERROR_DESCRIPTOR)}
					</p>
					<Button
						variant="secondary"
						small
						onClick={() => void blocks.reload()}
						data-flx="tetatet.soundboard.settings.blocks.retry"
					>
						{i18n._(TRY_AGAIN_DESCRIPTOR)}
					</Button>
				</div>
			);
		} else if (data === null) {
			body = (
				<div className={styles.spinnerWrap} data-flx="tetatet.soundboard.settings.blocks.loading">
					<Spinner data-flx="tetatet.soundboard.settings.blocks.spinner" />
				</div>
			);
		} else {
			body = (
				<>
					{data.blocked.length === 0 ? (
						<p className={styles.stateText} data-flx="tetatet.soundboard.settings.blocks.empty">
							{i18n._(SOUNDBOARD_BLOCKS_EMPTY_DESCRIPTOR)}
						</p>
					) : (
						<div className={styles.list} data-flx="tetatet.soundboard.settings.blocks.list">
							{data.blocked.map((entry) => (
								<div
									key={entry.sound_id}
									className={styles.row}
									data-flx="tetatet.soundboard.settings.blocks.blocked-row"
								>
									<div className={styles.info} data-flx="tetatet.soundboard.settings.blocks.blocked-info">
										<div className={styles.nameLine} data-flx="tetatet.soundboard.settings.blocks.blocked-name-line">
											<span className={styles.name} data-flx="tetatet.soundboard.settings.blocks.blocked-name">
												{entry.name}
											</span>
											{entry.owner_id !== guildId ? (
												<span
													className={styles.badge}
													data-flx="tetatet.soundboard.settings.blocks.blocked-external-badge"
												>
													{i18n._(SOUNDBOARD_FROM_ANOTHER_COMMUNITY_BADGE_DESCRIPTOR)}
												</span>
											) : null}
										</div>
									</div>
									<div className={styles.actions} data-flx="tetatet.soundboard.settings.blocks.blocked-actions">
										<Button
											variant="secondary"
											small
											disabled={blocks.busyIds.has(entry.sound_id)}
											onClick={() => void blocks.unblock(entry.sound_id)}
											data-flx="tetatet.soundboard.settings.blocks.unblock"
										>
											{i18n._(SOUNDBOARD_UNBLOCK_ACTION_DESCRIPTOR)}
										</Button>
									</div>
								</div>
							))}
						</div>
					)}
					<h3 className={styles.heading} data-flx="tetatet.soundboard.settings.blocks.recent-heading">
						{i18n._(SOUNDBOARD_RECENT_EXTERNAL_TITLE_DESCRIPTOR)}
					</h3>
					{data.recent_external.length === 0 ? (
						<p className={styles.stateText} data-flx="tetatet.soundboard.settings.blocks.recent-empty">
							{i18n._(SOUNDBOARD_RECENT_EXTERNAL_EMPTY_DESCRIPTOR)}
						</p>
					) : (
						<div className={styles.list} data-flx="tetatet.soundboard.settings.blocks.recent-list">
							{data.recent_external.map((entry) => (
								<RecentRow
									key={entry.sound_id}
									guildId={guildId}
									entry={entry}
									blocks={blocks}
									data-flx="tetatet.soundboard.settings.soundboard-blocks-section.recent-row"
								/>
							))}
						</div>
					)}
				</>
			);
		}

		return (
			<div className={styles.section} data-flx="tetatet.soundboard.settings.blocks.section">
				<h3 className={styles.heading} data-flx="tetatet.soundboard.settings.blocks.heading">
					{i18n._(SOUNDBOARD_BLOCKS_TITLE_DESCRIPTOR)}
				</h3>
				<p className={styles.helpText} data-flx="tetatet.soundboard.settings.blocks.explanation">
					{i18n._(SOUNDBOARD_BLOCKS_DESCRIPTION_DESCRIPTOR)}
				</p>
				{body}
			</div>
		);
	},
);

SoundboardBlocksSection.displayName = 'SoundboardBlocksSection';

export default SoundboardBlocksSection;
