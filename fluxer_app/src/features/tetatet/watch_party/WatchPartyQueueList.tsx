// SPDX-License-Identifier: AGPL-3.0-or-later

import {ExternalLink} from '@app/features/app/components/shared/ExternalLink';
import {
	WATCH_PARTY_ADDED_BY_DESCRIPTOR,
	WATCH_PARTY_AUTOPLAY_DESCRIPTOR,
	WATCH_PARTY_MOVE_DOWN_DESCRIPTOR,
	WATCH_PARTY_MOVE_UP_DESCRIPTOR,
	WATCH_PARTY_MOVED_TO_DESCRIPTOR,
	WATCH_PARTY_PLAY_ITEM_DESCRIPTOR,
	WATCH_PARTY_PLAY_NEXT_DESCRIPTOR,
	WATCH_PARTY_QUEUE_EMPTY_DESCRIPTOR,
	WATCH_PARTY_QUEUE_TITLE_DESCRIPTOR,
	WATCH_PARTY_REMOVE_ITEM_DESCRIPTOR,
	WATCH_PARTY_SOMEONE_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyPrefs from '@app/features/tetatet/watch_party/WatchPartyPrefs';
import type {QueueItem} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import WatchPartyRuntime from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {Button} from '@app/features/ui/button/Button';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import Users from '@app/features/user/state/Users';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {useLingui} from '@lingui/react/macro';
import {ArrowDownIcon, ArrowUpIcon, PlayIcon, TrashIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useEffect, useRef} from 'react';

type QueueAction = 'play' | 'up' | 'down' | 'remove';

interface QueueListProps {
	// Says where an item moved, in the panel's status region.
	onAnnounce: (text: string) => void;
	// Where focus goes when the last item is removed.
	onEmptied: () => void;
}

function useAdderName(): (userId: string) => string | null {
	const guildId = WatchPartyRuntime.guildId;
	const channelId = WatchPartyRuntime.channelId ?? undefined;
	return (userId) => {
		const user = Users.getUser(userId);
		return user ? NicknameUtils.getNickname(user, guildId, channelId) : null;
	};
}

export const WatchPartyQueueList = observer(({onAnnounce, onEmptied}: QueueListProps) => {
	const {i18n} = useLingui();
	const view = WatchPartyRuntime.view;
	const isHost = view.role === 'host';
	const items = view.full.queue;
	const adderName = useAdderName();
	const listRef = useRef<HTMLOListElement>(null);
	// After a removal, focus moves to the row that took its place. After a move it stays on
	// the same button of the moved row, which React may have taken out and put back.
	const focusAfterRemove = useRef<{index: number} | null>(null);
	const focusAfterMove = useRef<{videoId: string; action: QueueAction} | null>(null);
	useEffect(() => {
		const moved = focusAfterMove.current;
		focusAfterMove.current = null;
		if (moved) {
			const row = listRef.current?.querySelector<HTMLElement>(`[data-video="${moved.videoId}"]`);
			const button = row?.querySelector<HTMLElement>(`[data-queue-action="${moved.action}"]`);
			if (button && document.activeElement !== button) button.focus();
		}
		const removed = focusAfterRemove.current;
		if (!removed) return;
		focusAfterRemove.current = null;
		const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-queue-action="remove"]');
		const next = rows?.[Math.min(removed.index, rows.length - 1)];
		if (next) next.focus();
		else onEmptied();
	}, [items, onEmptied]);

	const run = (item: QueueItem, index: number, action: QueueAction) => {
		if (action === 'play') {
			WatchPartyRuntime.playFromQueue(item.videoId);
			return;
		}
		if (action === 'remove') {
			focusAfterRemove.current = {index};
			WatchPartyRuntime.removeFromQueue(item.videoId);
			return;
		}
		focusAfterMove.current = {videoId: item.videoId, action};
		const moved = WatchPartyRuntime.moveInQueue(item.videoId, action === 'up' ? -1 : 1);
		if (moved !== null) {
			onAnnounce(i18n._(WATCH_PARTY_MOVED_TO_DESCRIPTOR, {position: moved + 1, count: items.length}));
		}
	};

	const iconButton = (
		item: QueueItem,
		index: number,
		action: QueueAction,
		label: string,
		icon: React.ReactNode,
		enabled: boolean,
	) => (
		<Tooltip text={label} data-flx="tetatet.watch-party.watch-party-queue-list.tooltip">
			<Button
				square
				small
				variant="secondary"
				icon={icon}
				aria-label={label}
				// Kept focusable at the ends of the list, so focus doesn't jump when a row moves there.
				aria-disabled={!enabled}
				className={clsx(!enabled && styles.buttonUnavailable)}
				data-queue-action={action}
				onClick={() => {
					if (enabled) run(item, index, action);
				}}
				data-flx="tetatet.watch-party.watch-party-queue-list.button.run"
			/>
		</Tooltip>
	);

	return (
		<section
			className={styles.queue}
			aria-label={i18n._(WATCH_PARTY_QUEUE_TITLE_DESCRIPTOR)}
			data-flx="tetatet.watch-party.watch-party-queue-list.queue"
		>
			<div className={styles.queueHeader} data-flx="tetatet.watch-party.watch-party-queue-list.queue-header">
				<h3 className={styles.queueTitle} data-flx="tetatet.watch-party.watch-party-queue-list.queue-title">
					{i18n._(WATCH_PARTY_QUEUE_TITLE_DESCRIPTOR)}
				</h3>
				{isHost && view.full.canPlayNext && (
					<Button
						small
						onClick={() => WatchPartyRuntime.playNext()}
						data-flx="tetatet.watch-party.watch-party-queue-list.button.play-next"
					>
						{i18n._(WATCH_PARTY_PLAY_NEXT_DESCRIPTOR)}
					</Button>
				)}
			</div>
			{isHost && (
				<Switch
					compact
					label={i18n._(WATCH_PARTY_AUTOPLAY_DESCRIPTOR)}
					value={view.full.autoplay}
					onChange={(enabled) => WatchPartyRuntime.setAutoplay(enabled)}
					data-flx="tetatet.watch-party.watch-party-queue-list.switch.set-autoplay"
				/>
			)}
			{items.length === 0 ? (
				<p className={styles.hint} data-flx="tetatet.watch-party.watch-party-queue-list.hint">
					{i18n._(WATCH_PARTY_QUEUE_EMPTY_DESCRIPTOR)}
				</p>
			) : (
				<ol ref={listRef} className={styles.queueList} data-flx="tetatet.watch-party.watch-party-queue-list.queue-list">
					{items.map((item, index) => {
						const name = adderName(item.by) ?? i18n._(WATCH_PARTY_SOMEONE_DESCRIPTOR);
						const video = item.videoId;
						return (
							<li
								key={video}
								className={styles.queueRow}
								data-video={video}
								data-flx="tetatet.watch-party.watch-party-queue-list.queue-row"
							>
								{/* The thumbnail comes from Google, so it waits for the YouTube consent. */}
								{WatchPartyPrefs.youtubeConsent && (
									<img
										className={styles.queueThumb}
										src={`https://i.ytimg.com/vi/${video}/mqdefault.jpg`}
										alt=""
										width={64}
										height={36}
										loading="lazy"
										referrerPolicy="no-referrer"
										data-flx="tetatet.watch-party.watch-party-queue-list.queue-thumb"
									/>
								)}
								<div className={styles.queueText} data-flx="tetatet.watch-party.watch-party-queue-list.queue-text">
									<ExternalLink
										href={`https://www.youtube.com/watch?v=${video}`}
										className={styles.queueLink}
										data-flx="tetatet.watch-party.watch-party-queue-list.external-link"
									>
										{video}
									</ExternalLink>
									<span className={styles.hint} data-flx="tetatet.watch-party.watch-party-queue-list.hint--2">
										{i18n._(WATCH_PARTY_ADDED_BY_DESCRIPTOR, {name})}
									</span>
								</div>
								{isHost && (
									<div className={styles.actions} data-flx="tetatet.watch-party.watch-party-queue-list.actions">
										{iconButton(
											item,
											index,
											'play',
											i18n._(WATCH_PARTY_PLAY_ITEM_DESCRIPTOR, {video}),
											<PlayIcon
												size={16}
												weight="fill"
												data-flx="tetatet.watch-party.watch-party-queue-list.play-icon"
											/>,
											true,
										)}
										{iconButton(
											item,
											index,
											'up',
											i18n._(WATCH_PARTY_MOVE_UP_DESCRIPTOR, {video}),
											<ArrowUpIcon size={16} data-flx="tetatet.watch-party.watch-party-queue-list.arrow-up-icon" />,
											index > 0,
										)}
										{iconButton(
											item,
											index,
											'down',
											i18n._(WATCH_PARTY_MOVE_DOWN_DESCRIPTOR, {video}),
											<ArrowDownIcon size={16} data-flx="tetatet.watch-party.watch-party-queue-list.arrow-down-icon" />,
											index < items.length - 1,
										)}
										{iconButton(
											item,
											index,
											'remove',
											i18n._(WATCH_PARTY_REMOVE_ITEM_DESCRIPTOR, {video}),
											<TrashIcon size={16} data-flx="tetatet.watch-party.watch-party-queue-list.trash-icon" />,
											true,
										)}
									</div>
								)}
							</li>
						);
					})}
				</ol>
			)}
		</section>
	);
});
