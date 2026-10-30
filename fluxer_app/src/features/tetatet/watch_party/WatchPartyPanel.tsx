// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Channel} from '@app/features/channel/models/Channel';
import {resolveSheetStartVisible} from '@app/features/tetatet/watch_party/WatchPartyCallView';
import {captionsLanguage, captionsPlayerVars} from '@app/features/tetatet/watch_party/WatchPartyCaptions';
import {WatchPartyChangeVideoForm} from '@app/features/tetatet/watch_party/WatchPartyChangeVideoForm';
import {WatchPartyConsent} from '@app/features/tetatet/watch_party/WatchPartyConsent';
import {
	WATCH_PARTY_ACCEPT_DESCRIPTOR,
	WATCH_PARTY_ACCEPT_FROM_DESCRIPTOR,
	WATCH_PARTY_ADD_TO_QUEUE_DESCRIPTOR,
	WATCH_PARTY_ASK_FOR_CONTROL_DESCRIPTOR,
	WATCH_PARTY_ASKED_DESCRIPTOR,
	WATCH_PARTY_ASKS_FOR_CONTROL_DESCRIPTOR,
	WATCH_PARTY_CAPTIONS_DESCRIPTOR,
	WATCH_PARTY_CAPTIONS_REOPEN_DESCRIPTOR,
	WATCH_PARTY_CHANGE_VIDEO_DESCRIPTOR,
	WATCH_PARTY_CONTINUE_WITHOUT_DESCRIPTOR,
	WATCH_PARTY_DECLINE_DESCRIPTOR,
	WATCH_PARTY_DECLINE_FROM_DESCRIPTOR,
	WATCH_PARTY_DUCKING_DESCRIPTOR,
	WATCH_PARTY_END_DESCRIPTOR,
	WATCH_PARTY_ERROR_EMBED_DESCRIPTOR,
	WATCH_PARTY_ERROR_GENERIC_DESCRIPTOR,
	WATCH_PARTY_ERROR_REFERRER_DESCRIPTOR,
	WATCH_PARTY_ERROR_UNAVAILABLE_DESCRIPTOR,
	WATCH_PARTY_EXCLUDED_DESCRIPTOR,
	WATCH_PARTY_HOSTED_BY_DESCRIPTOR,
	WATCH_PARTY_JOIN_DESCRIPTOR,
	WATCH_PARTY_LOAD_FAILED_DESCRIPTOR,
	WATCH_PARTY_NOBODY_JOINED_DESCRIPTOR,
	WATCH_PARTY_OLDER_VERSION_DESCRIPTOR,
	WATCH_PARTY_PASS_CONTROL_DESCRIPTOR,
	WATCH_PARTY_PASS_CONTROL_TO_DESCRIPTOR,
	WATCH_PARTY_PLAY_DESCRIPTOR,
	WATCH_PARTY_PLAYER_LABEL_DESCRIPTOR,
	WATCH_PARTY_PLAYING_ELSEWHERE_DESCRIPTOR,
	WATCH_PARTY_REGION_LABEL_DESCRIPTOR,
	WATCH_PARTY_REPLY_BUSY_DESCRIPTOR,
	WATCH_PARTY_REPLY_DECLINED_DESCRIPTOR,
	WATCH_PARTY_REPLY_EXPIRED_DESCRIPTOR,
	WATCH_PARTY_SOMEONE_DESCRIPTOR,
	WATCH_PARTY_SYNC_NOW_DESCRIPTOR,
	WATCH_PARTY_WAIT_FOR_EVERYONE_DESCRIPTOR,
	WATCH_PARTY_WAITING_FOR_DESCRIPTOR,
	WATCH_PARTY_WAITING_SOMEONE_DESCRIPTOR,
	WATCH_PARTY_WATCH_HERE_DESCRIPTOR,
	WATCH_PARTY_YOU_ARE_HOST_DESCRIPTOR,
	WATCH_TOGETHER_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyPrefs from '@app/features/tetatet/watch_party/WatchPartyPrefs';
import {WatchPartyQueueList} from '@app/features/tetatet/watch_party/WatchPartyQueueList';
import WatchPartyRuntime, {ensureWatchPartyRuntime} from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {openWatchPartyStartModal} from '@app/features/tetatet/watch_party/WatchPartyStartModal';
import {YouTubePlayerAdapter} from '@app/features/tetatet/watch_party/YouTubePlayerAdapter';
import {Button} from '@app/features/ui/button/Button';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import Users from '@app/features/user/state/Users';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {parseVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import type {I18n, MessageDescriptor} from '@lingui/core';
import {useLingui} from '@lingui/react/macro';
import {MonitorPlayIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useCallback, useEffect, useRef, useState} from 'react';

export type WatchPartyPanelLayout = 'call' | 'sheet';

function errorDescriptor(code: number): MessageDescriptor {
	if (code === 2 || code === 100) return WATCH_PARTY_ERROR_UNAVAILABLE_DESCRIPTOR;
	if (code === 101 || code === 150) return WATCH_PARTY_ERROR_EMBED_DESCRIPTOR;
	if (code === 153) return WATCH_PARTY_ERROR_REFERRER_DESCRIPTOR;
	return WATCH_PARTY_ERROR_GENERIC_DESCRIPTOR;
}

function useDisplayName(): (identity: string) => string | null {
	const guildId = WatchPartyRuntime.guildId;
	const channelId = WatchPartyRuntime.channelId ?? undefined;
	return (identity) => {
		const user = Users.getUser(parseVoiceParticipantIdentity(identity).userId);
		return user ? NicknameUtils.getNickname(user, guildId, channelId) : null;
	};
}

function listNames(i18n: I18n, names: Array<string>): string {
	try {
		return new Intl.ListFormat(i18n.locale, {type: 'conjunction'}).format(names);
	} catch {
		return names.join(', ');
	}
}

const VISIBILITY_THRESHOLDS = [0, 0.25, 0.5, 0.75, 1];

const WatchPartyPlayerHost = observer(() => {
	const {i18n} = useLingui();
	const containerRef = useRef<HTMLDivElement>(null);
	const boxRef = useRef<HTMLDivElement>(null);
	const [loadFailed, setLoadFailed] = useState(false);
	const ariaLabel = i18n._(WATCH_PARTY_PLAYER_LABEL_DESCRIPTOR);
	const language = captionsLanguage(i18n.locale);
	useEffect(() => {
		WatchPartyRuntime.setCaptionsLanguage(language);
	}, [language]);
	// Under half visible counts as hidden: no scripted starts, and a pause after a short grace.
	useEffect(() => {
		const box = boxRef.current;
		if (!box || typeof IntersectionObserver === 'undefined') return;
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries.at(-1);
				if (entry) WatchPartyRuntime.setPlayerVisibility(entry.isIntersecting ? entry.intersectionRatio : 0);
			},
			{threshold: VISIBILITY_THRESHOLDS},
		);
		observer.observe(box);
		return () => {
			observer.disconnect();
			WatchPartyRuntime.resetPlayerVisibility();
		};
	}, []);
	useEffect(() => {
		const container = containerRef.current;
		const videoId = WatchPartyRuntime.view.videoId;
		if (!container || !videoId) return;
		const target = document.createElement('div');
		container.appendChild(target);
		let cancelled = false;
		let adapter: YouTubePlayerAdapter | null = null;
		YouTubePlayerAdapter.create(target, {
			videoId,
			startSeconds: WatchPartyRuntime.timelinePosition,
			ariaLabel,
			playerVars: captionsPlayerVars(WatchPartyPrefs.captionsEnabled, WatchPartyRuntime.captionsLanguageCode),
			events: {
				onReady: (player) => WatchPartyRuntime.attachPlayer(player),
				onStateChange: (state) => WatchPartyRuntime.onPlayerStateChange(state),
				onPlaybackRateChange: () => WatchPartyRuntime.onPlaybackRateChange(),
				onError: (code) => WatchPartyRuntime.onPlayerError(code),
				onAutoplayBlocked: () => WatchPartyRuntime.onAutoplayBlocked(),
				onApiChange: () => WatchPartyRuntime.onApiChange(),
			},
		})
			.then((created) => {
				if (cancelled) created.destroy();
				else adapter = created;
			})
			.catch(() => {
				if (!cancelled) setLoadFailed(true);
			});
		return () => {
			cancelled = true;
			if (adapter) {
				WatchPartyRuntime.detachPlayer(adapter);
				adapter.destroy();
			}
			container.replaceChildren();
		};
	}, [ariaLabel]);
	return (
		<div
			ref={boxRef}
			className={styles.playerBox}
			data-flx="tetatet.watch-party.watch-party-panel.watch-party-player-host.player-box"
		>
			<div ref={containerRef} data-flx="tetatet.watch-party.watch-party-panel.watch-party-player-host.div" />
			{loadFailed && (
				<div
					role="alert"
					className={styles.status}
					data-flx="tetatet.watch-party.watch-party-panel.watch-party-player-host.status"
				>
					{i18n._(WATCH_PARTY_LOAD_FAILED_DESCRIPTOR)}
				</div>
			)}
		</div>
	);
});

// Another mounted panel owns the player. Only one player exists at a time.
const WatchPartyElsewhere = observer(({panelId}: {panelId: number}) => {
	const {i18n} = useLingui();
	return (
		<div
			className={clsx(styles.playerBox, styles.elsewhere)}
			data-flx="tetatet.watch-party.watch-party-panel.watch-party-elsewhere.player-box"
		>
			<span data-flx="tetatet.watch-party.watch-party-panel.watch-party-elsewhere.span">
				{i18n._(WATCH_PARTY_PLAYING_ELSEWHERE_DESCRIPTOR)}
			</span>
			<Button
				small
				onClick={() => WatchPartyRuntime.claimPlayer(panelId)}
				data-flx="tetatet.watch-party.watch-party-panel.watch-party-elsewhere.button.claim-player"
			>
				{i18n._(WATCH_PARTY_WATCH_HERE_DESCRIPTOR)}
			</Button>
		</div>
	);
});

// Announced by screen readers: hold progress, requests for control and their answers.
// New rows never take focus; if a focused row goes away, focus lands on the region.
const WatchPartyStatus = observer(
	({announcement, statusRef}: {announcement: string | null; statusRef: React.RefObject<HTMLDivElement | null>}) => {
		const {i18n} = useLingui();
		const displayName = useDisplayName();
		const view = WatchPartyRuntime.view;
		const full = view.full;
		const isHost = view.role === 'host';
		const someone = i18n._(WATCH_PARTY_SOMEONE_DESCRIPTOR);
		const hostName = view.host ? (displayName(view.host) ?? someone) : someone;
		const focusedRequest = useRef<string | null>(null);
		const trackFocus = (identity: string) => {
			focusedRequest.current = identity;
		};
		const clearFocus = () => {
			focusedRequest.current = null;
		};
		useEffect(() => {
			const focused = focusedRequest.current;
			if (focused && !full.requests.includes(focused)) {
				focusedRequest.current = null;
				statusRef.current?.focus();
			}
		}, [full.requests, statusRef]);
		const waitingNames = full.waitingFor
			.filter((identity) => identity !== view.localIdentity)
			.map((identity) => displayName(identity) ?? someone);
		let reply: string | null = null;
		if (!isHost && full.requesterStatus === 'cooldown') {
			if (full.requesterResult === 'declined') reply = i18n._(WATCH_PARTY_REPLY_DECLINED_DESCRIPTOR, {name: hostName});
			if (full.requesterResult === 'expired') reply = i18n._(WATCH_PARTY_REPLY_EXPIRED_DESCRIPTOR, {name: hostName});
			if (full.requesterResult === 'busy') reply = i18n._(WATCH_PARTY_REPLY_BUSY_DESCRIPTOR, {name: hostName});
		}
		return (
			<div
				ref={statusRef}
				role="status"
				tabIndex={-1}
				className={styles.statusRegion}
				data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.status-region"
			>
				{full.holding && (
					<div className={styles.bar} data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.bar">
						<span className={styles.hint} data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.hint">
							{waitingNames.length > 0
								? i18n._(WATCH_PARTY_WAITING_FOR_DESCRIPTOR, {names: listNames(i18n, waitingNames)})
								: i18n._(WATCH_PARTY_WAITING_SOMEONE_DESCRIPTOR)}
						</span>
						{isHost && (
							<Button
								small
								variant="secondary"
								onClick={() => WatchPartyRuntime.continueWithoutWaiting()}
								data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.button.continue-without-waiting"
							>
								{i18n._(WATCH_PARTY_CONTINUE_WITHOUT_DESCRIPTOR)}
							</Button>
						)}
					</div>
				)}
				{full.excludedFromHold && (
					<span className={styles.hint} data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.hint--2">
						{i18n._(WATCH_PARTY_EXCLUDED_DESCRIPTOR)}
					</span>
				)}
				{reply && (
					<span className={styles.hint} data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.hint--3">
						{reply}
					</span>
				)}
				{isHost &&
					full.requests.map((identity) => {
						const name = displayName(identity) ?? someone;
						return (
							<div
								key={identity}
								className={styles.request}
								data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.request"
							>
								<span
									className={styles.requestText}
									data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.request-text"
								>
									{i18n._(WATCH_PARTY_ASKS_FOR_CONTROL_DESCRIPTOR, {name})}
								</span>
								<div
									className={styles.actions}
									data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.actions"
								>
									<Button
										small
										aria-label={i18n._(WATCH_PARTY_ACCEPT_FROM_DESCRIPTOR, {name})}
										onFocus={() => trackFocus(identity)}
										onBlur={clearFocus}
										onClick={() => WatchPartyRuntime.acceptControlRequest(identity)}
										data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.button.accept-control-request"
									>
										{i18n._(WATCH_PARTY_ACCEPT_DESCRIPTOR)}
									</Button>
									<Button
										small
										variant="secondary"
										aria-label={i18n._(WATCH_PARTY_DECLINE_FROM_DESCRIPTOR, {name})}
										onFocus={() => trackFocus(identity)}
										onBlur={clearFocus}
										onClick={() => WatchPartyRuntime.declineControlRequest(identity)}
										data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.button.decline-control-request"
									>
										{i18n._(WATCH_PARTY_DECLINE_DESCRIPTOR)}
									</Button>
								</div>
							</div>
						);
					})}
				{announcement && (
					<span
						className={styles.visuallyHidden}
						data-flx="tetatet.watch-party.watch-party-panel.watch-party-status.visually-hidden"
					>
						{announcement}
					</span>
				)}
			</div>
		);
	},
);

const WatchPartyControls = observer(({addButtonRef}: {addButtonRef: React.RefObject<HTMLButtonElement | null>}) => {
	const {i18n} = useLingui();
	const [passOpen, setPassOpen] = useState(false);
	const [changeOpen, setChangeOpen] = useState(false);
	const closeForm = useCallback(() => setChangeOpen(false), []);
	const displayName = useDisplayName();
	const view = WatchPartyRuntime.view;
	const full = view.full;
	const isHost = view.role === 'host';
	const isMember = !isHost && view.followerStatus !== 'pending';
	const hasQueue = full.hostCaps.includes('queue');
	const canAskForControl = isMember && full.hostCaps.includes('control');
	const error = WatchPartyRuntime.playerError;
	const hostName = view.host ? (displayName(view.host) ?? i18n._(WATCH_PARTY_SOMEONE_DESCRIPTOR)) : '';
	const candidates = view.members.filter((member) => member !== view.localIdentity);
	const showForm = changeOpen && (isHost || (isMember && hasQueue));
	return (
		<>
			<div className={styles.bar} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.bar">
				<span className={styles.host} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.host">
					{isHost
						? i18n._(WATCH_PARTY_YOU_ARE_HOST_DESCRIPTOR)
						: i18n._(WATCH_PARTY_HOSTED_BY_DESCRIPTOR, {name: hostName})}
				</span>
				<div className={styles.actions} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.actions">
					{isHost && full.needsPlayTap && (
						<Button
							small
							onClick={() => WatchPartyRuntime.playHere()}
							data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.play-here"
						>
							{i18n._(WATCH_PARTY_PLAY_DESCRIPTOR)}
						</Button>
					)}
					{(isHost || (isMember && hasQueue)) && (
						<Button
							ref={addButtonRef}
							small
							variant="secondary"
							aria-expanded={changeOpen}
							disabled={!WatchPartyPrefs.youtubeConsent}
							onClick={() => setChangeOpen(!changeOpen)}
							data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.set-change-open"
						>
							{i18n._(isHost ? WATCH_PARTY_CHANGE_VIDEO_DESCRIPTOR : WATCH_PARTY_ADD_TO_QUEUE_DESCRIPTOR)}
						</Button>
					)}
					{isHost && (
						<>
							<Button
								small
								variant="secondary"
								aria-expanded={passOpen}
								onClick={() => setPassOpen(!passOpen)}
								data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.set-pass-open"
							>
								{i18n._(WATCH_PARTY_PASS_CONTROL_DESCRIPTOR)}
							</Button>
							<Button
								small
								variant="danger"
								onClick={() => WatchPartyRuntime.end()}
								data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.end"
							>
								{i18n._(WATCH_PARTY_END_DESCRIPTOR)}
							</Button>
						</>
					)}
					{canAskForControl && (
						<Button
							small
							variant="secondary"
							disabled={full.requesterStatus !== 'idle'}
							onClick={() => WatchPartyRuntime.requestControl()}
							data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.request-control"
						>
							{i18n._(
								full.requesterStatus === 'asked'
									? WATCH_PARTY_ASKED_DESCRIPTOR
									: WATCH_PARTY_ASK_FOR_CONTROL_DESCRIPTOR,
							)}
						</Button>
					)}
					{!isHost && view.followerStatus === 'pending' && (
						<Button
							small
							disabled={!WatchPartyRuntime.playerReady}
							onClick={() => WatchPartyRuntime.join()}
							data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.join"
						>
							{i18n._(WATCH_PARTY_JOIN_DESCRIPTOR)}
						</Button>
					)}
					{!isHost && view.followerStatus === 'detached' && error === null && (
						<Button
							small
							onClick={() => WatchPartyRuntime.syncNow()}
							data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.sync-now"
						>
							{i18n._(WATCH_PARTY_SYNC_NOW_DESCRIPTOR)}
						</Button>
					)}
				</div>
			</div>
			{error !== null && (
				<div
					role="alert"
					className={styles.error}
					data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.error"
				>
					{i18n._(errorDescriptor(error))}
				</div>
			)}
			{showForm && (
				<WatchPartyChangeVideoForm
					onDone={closeForm}
					canQueue={isHost || hasQueue}
					data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.watch-party-change-video-form"
				/>
			)}
			{isHost && passOpen && (
				<ul
					className={styles.memberList}
					data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.member-list"
				>
					{candidates.length === 0 && (
						<li className={styles.hint} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.hint">
							{i18n._(WATCH_PARTY_NOBODY_JOINED_DESCRIPTOR)}
						</li>
					)}
					{candidates.map((member) => {
						const name = displayName(member) ?? i18n._(WATCH_PARTY_SOMEONE_DESCRIPTOR);
						const older = full.olderMembers.includes(member);
						return (
							<li
								key={member}
								className={styles.member}
								data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.li"
							>
								<Button
									small
									variant="secondary"
									aria-label={i18n._(WATCH_PARTY_PASS_CONTROL_TO_DESCRIPTOR, {name})}
									onClick={() => {
										setPassOpen(false);
										WatchPartyRuntime.passControl(member);
									}}
									data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.set-pass-open--2"
								>
									{name}
								</Button>
								{older && (
									<span
										className={styles.hint}
										data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.hint--2"
									>
										{i18n._(WATCH_PARTY_OLDER_VERSION_DESCRIPTOR)}
									</span>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</>
	);
});

const WatchPartySettings = observer(() => {
	const {i18n} = useLingui();
	const isHost = WatchPartyRuntime.view.role === 'host';
	return (
		<div className={styles.settings} data-flx="tetatet.watch-party.watch-party-panel.watch-party-settings.settings">
			<Switch
				compact
				label={i18n._(WATCH_PARTY_DUCKING_DESCRIPTOR)}
				value={WatchPartyPrefs.duckingEnabled}
				onChange={(enabled) => WatchPartyRuntime.setDuckingEnabled(enabled)}
				data-flx="tetatet.watch-party.watch-party-panel.watch-party-settings.switch.set-ducking-enabled"
			/>
			<Switch
				compact
				label={i18n._(WATCH_PARTY_CAPTIONS_DESCRIPTOR)}
				description={
					WatchPartyRuntime.captionsNeedNewPlayer ? i18n._(WATCH_PARTY_CAPTIONS_REOPEN_DESCRIPTOR) : undefined
				}
				value={WatchPartyPrefs.captionsEnabled}
				onChange={(enabled) => WatchPartyRuntime.setCaptionsEnabled(enabled)}
				data-flx="tetatet.watch-party.watch-party-panel.watch-party-settings.switch.set-captions-enabled"
			/>
			{isHost && (
				<Switch
					compact
					label={i18n._(WATCH_PARTY_WAIT_FOR_EVERYONE_DESCRIPTOR)}
					value={WatchPartyPrefs.waitForEveryone}
					onChange={(enabled) => WatchPartyRuntime.setWaitForEveryone(enabled)}
					data-flx="tetatet.watch-party.watch-party-panel.watch-party-settings.switch.set-wait-for-everyone"
				/>
			)}
		</div>
	);
});

const WatchPartyPanelInner = observer(({layout}: {layout: WatchPartyPanelLayout}) => {
	const {i18n} = useLingui();
	const rootRef = useRef<HTMLElement>(null);
	const statusRef = useRef<HTMLDivElement>(null);
	const addButtonRef = useRef<HTMLButtonElement>(null);
	const [panelId, setPanelId] = useState<number | null>(null);
	const [announcement, setAnnouncement] = useState<string | null>(null);
	useEffect(() => {
		const element = rootRef.current;
		if (!element) return;
		const registration = WatchPartyRuntime.registerPanel(element);
		setPanelId(registration.id);
		return registration.dispose;
	}, []);
	const focusAddButton = useCallback(() => addButtonRef.current?.focus(), []);
	const ownsPlayer = panelId !== null && WatchPartyRuntime.playerOwner === panelId;
	const showQueue = WatchPartyRuntime.view.full.hostCaps.includes('queue');
	let player: React.ReactNode = null;
	if (!WatchPartyPrefs.youtubeConsent) {
		player = (
			<WatchPartyConsent data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-consent" />
		);
	} else if (ownsPlayer) {
		player = (
			<WatchPartyPlayerHost data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-player-host" />
		);
	} else if (panelId !== null) {
		player = (
			<WatchPartyElsewhere
				panelId={panelId}
				data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-elsewhere"
			/>
		);
	}
	return (
		<section
			ref={rootRef}
			className={clsx(styles.panel, layout === 'call' ? styles.panelCall : styles.panelSheet)}
			tabIndex={-1}
			aria-label={i18n._(WATCH_PARTY_REGION_LABEL_DESCRIPTOR)}
			data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.panel"
		>
			<div className={styles.stage} data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.stage">
				{player}
			</div>
			<div className={styles.side} data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.side">
				{/* Hold progress and requests for control stay outside the scrolling part, so a host always sees them. */}
				<WatchPartyStatus
					announcement={announcement}
					statusRef={statusRef}
					data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-status"
				/>
				{/* Only this part scrolls, so reaching the queue never scrolls the player away. */}
				<div className={styles.body} data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.body">
					<WatchPartyControls
						addButtonRef={addButtonRef}
						data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-controls"
					/>
					{showQueue && (
						<WatchPartyQueueList
							onAnnounce={setAnnouncement}
							onEmptied={focusAddButton}
							data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-queue-list"
						/>
					)}
					<WatchPartySettings data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-settings" />
				</div>
			</div>
		</section>
	);
});

// The sheet's compact preview has no height, so its control bar, and the "Watch together"
// button in it, can't be reached. The sheet gets its own start button instead.
const WatchPartySheetStart = observer(() => {
	const {i18n} = useLingui();
	return (
		<Button
			variant="secondary"
			leftIcon={
				<MonitorPlayIcon
					weight="bold"
					size={18}
					aria-hidden={true}
					data-flx="tetatet.watch-party.watch-party-panel.watch-party-sheet-start.monitor-play-icon"
				/>
			}
			onClick={openWatchPartyStartModal}
			data-flx="tetatet.watch-party.watch-party-panel.watch-party-sheet-start.button.open-start-modal"
		>
			{i18n._(WATCH_TOGETHER_DESCRIPTOR)}
		</Button>
	);
});

export const WatchPartyPanel = observer(
	({channel, layout = 'call'}: {channel: Channel; layout?: WatchPartyPanelLayout}) => {
		useEffect(() => {
			ensureWatchPartyRuntime();
		}, []);
		useEffect(() => WatchPartyRuntime.registerCallView(channel.id), [channel.id]);
		const runtime = WatchPartyRuntime;
		const showSheetStart =
			layout === 'sheet' &&
			resolveSheetStartVisible({
				available: runtime.availability === 'available',
				hasSession: runtime.hasSession,
				connectedChannelId: runtime.channelId,
				channelId: channel.id,
			});
		if (showSheetStart) {
			return <WatchPartySheetStart data-flx="tetatet.watch-party.watch-party-panel.watch-party-sheet-start" />;
		}
		if (runtime.availability !== 'available' || runtime.view.role === 'idle') return null;
		if (runtime.channelId !== channel.id) return null;
		return (
			<WatchPartyPanelInner layout={layout} data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner" />
		);
	},
);
