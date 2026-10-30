// SPDX-License-Identifier: AGPL-3.0-or-later

import type {Channel} from '@app/features/channel/models/Channel';
import {WatchPartyChangeVideoForm} from '@app/features/tetatet/watch_party/WatchPartyChangeVideoForm';
import {WatchPartyConsent} from '@app/features/tetatet/watch_party/WatchPartyConsent';
import {
	WATCH_PARTY_CHANGE_VIDEO_DESCRIPTOR,
	WATCH_PARTY_DUCKING_DESCRIPTOR,
	WATCH_PARTY_END_DESCRIPTOR,
	WATCH_PARTY_ERROR_EMBED_DESCRIPTOR,
	WATCH_PARTY_ERROR_GENERIC_DESCRIPTOR,
	WATCH_PARTY_ERROR_REFERRER_DESCRIPTOR,
	WATCH_PARTY_ERROR_UNAVAILABLE_DESCRIPTOR,
	WATCH_PARTY_HOSTED_BY_DESCRIPTOR,
	WATCH_PARTY_JOIN_DESCRIPTOR,
	WATCH_PARTY_LOAD_FAILED_DESCRIPTOR,
	WATCH_PARTY_NOBODY_JOINED_DESCRIPTOR,
	WATCH_PARTY_PASS_CONTROL_DESCRIPTOR,
	WATCH_PARTY_PASS_CONTROL_TO_DESCRIPTOR,
	WATCH_PARTY_PLAYER_LABEL_DESCRIPTOR,
	WATCH_PARTY_REGION_LABEL_DESCRIPTOR,
	WATCH_PARTY_SOMEONE_DESCRIPTOR,
	WATCH_PARTY_SYNC_NOW_DESCRIPTOR,
	WATCH_PARTY_YOU_ARE_HOST_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyPrefs from '@app/features/tetatet/watch_party/WatchPartyPrefs';
import WatchPartyRuntime, {ensureWatchPartyRuntime} from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {YouTubePlayerAdapter} from '@app/features/tetatet/watch_party/YouTubePlayerAdapter';
import {Button} from '@app/features/ui/button/Button';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import Users from '@app/features/user/state/Users';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {parseVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import type {MessageDescriptor} from '@lingui/core';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useEffect, useRef, useState} from 'react';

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

const WatchPartyPlayerHost = observer(() => {
	const {i18n} = useLingui();
	const containerRef = useRef<HTMLDivElement>(null);
	const [loadFailed, setLoadFailed] = useState(false);
	const ariaLabel = i18n._(WATCH_PARTY_PLAYER_LABEL_DESCRIPTOR);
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
			events: {
				onReady: (player) => WatchPartyRuntime.attachPlayer(player),
				onStateChange: (state) => WatchPartyRuntime.onPlayerStateChange(state),
				onPlaybackRateChange: () => WatchPartyRuntime.onPlaybackRateChange(),
				onError: (code) => WatchPartyRuntime.onPlayerError(code),
				onAutoplayBlocked: () => WatchPartyRuntime.onAutoplayBlocked(),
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

const WatchPartyControls = observer(() => {
	const {i18n} = useLingui();
	const [passOpen, setPassOpen] = useState(false);
	const [changeOpen, setChangeOpen] = useState(false);
	const displayName = useDisplayName();
	const view = WatchPartyRuntime.view;
	const isHost = view.role === 'host';
	const error = WatchPartyRuntime.playerError;
	const hostName = view.host ? (displayName(view.host) ?? i18n._(WATCH_PARTY_SOMEONE_DESCRIPTOR)) : '';
	const candidates = view.members.filter((member) => member !== view.localIdentity);
	return (
		<>
			<div className={styles.bar} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.bar">
				<span className={styles.host} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.host">
					{isHost
						? i18n._(WATCH_PARTY_YOU_ARE_HOST_DESCRIPTOR)
						: i18n._(WATCH_PARTY_HOSTED_BY_DESCRIPTOR, {name: hostName})}
				</span>
				<div className={styles.actions} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.actions">
					{isHost && (
						<>
							<Button
								small
								variant="secondary"
								aria-expanded={changeOpen}
								disabled={!WatchPartyPrefs.youtubeConsent}
								onClick={() => setChangeOpen(!changeOpen)}
								data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.button.set-change-open"
							>
								{i18n._(WATCH_PARTY_CHANGE_VIDEO_DESCRIPTOR)}
							</Button>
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
			{isHost && changeOpen && (
				<WatchPartyChangeVideoForm
					onDone={() => setChangeOpen(false)}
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
						return (
							<li key={member} data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.li">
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
							</li>
						);
					})}
				</ul>
			)}
			<Switch
				compact
				label={i18n._(WATCH_PARTY_DUCKING_DESCRIPTOR)}
				value={WatchPartyPrefs.duckingEnabled}
				onChange={(enabled) => WatchPartyRuntime.setDuckingEnabled(enabled)}
				data-flx="tetatet.watch-party.watch-party-panel.watch-party-controls.switch.set-ducking-enabled"
			/>
		</>
	);
});

const WatchPartyPanelInner = observer(() => {
	const {i18n} = useLingui();
	const rootRef = useRef<HTMLElement>(null);
	useEffect(() => {
		const element = rootRef.current;
		if (!element) return;
		return WatchPartyRuntime.registerPanel(element);
	}, []);
	return (
		<section
			ref={rootRef}
			className={styles.panel}
			tabIndex={-1}
			aria-label={i18n._(WATCH_PARTY_REGION_LABEL_DESCRIPTOR)}
			data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.panel"
		>
			{WatchPartyPrefs.youtubeConsent ? (
				<WatchPartyPlayerHost data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-player-host" />
			) : (
				<WatchPartyConsent data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-consent" />
			)}
			<WatchPartyControls data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner.watch-party-controls" />
		</section>
	);
});

export const WatchPartyPanel = observer(({channel}: {channel: Channel}) => {
	useEffect(() => {
		ensureWatchPartyRuntime();
	}, []);
	useEffect(() => WatchPartyRuntime.registerCallView(channel.id), [channel.id]);
	const runtime = WatchPartyRuntime;
	if (runtime.availability !== 'available' || runtime.view.role === 'idle') return null;
	if (runtime.channelId !== channel.id) return null;
	return <WatchPartyPanelInner data-flx="tetatet.watch-party.watch-party-panel.watch-party-panel-inner" />;
});
