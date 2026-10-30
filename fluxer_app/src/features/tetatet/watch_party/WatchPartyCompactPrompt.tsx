// SPDX-License-Identifier: AGPL-3.0-or-later

import {resolveCompactPromptState} from '@app/features/tetatet/watch_party/WatchPartyCallView';
import {
	WATCH_PARTY_ACCEPT_DESCRIPTOR,
	WATCH_PARTY_ASKS_FOR_CONTROL_DESCRIPTOR,
	WATCH_PARTY_DECLINE_DESCRIPTOR,
	WATCH_PARTY_IN_PROGRESS_DESCRIPTOR,
	WATCH_PARTY_OPEN_CALL_VIEW_ACTION_DESCRIPTOR,
	WATCH_PARTY_SOMEONE_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyRuntime, {ensureWatchPartyRuntime} from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {Button} from '@app/features/ui/button/Button';
import Users from '@app/features/user/state/Users';
import * as NicknameUtils from '@app/features/user/utils/NicknameUtils';
import {parseVoiceParticipantIdentity} from '@app/features/voice/utils/VoiceParticipantIdentity';
import {useLingui} from '@lingui/react/macro';
import {MonitorPlayIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useEffect} from 'react';

// Shown in the compact call view, which has no room for the player. A host there still
// sees the newest request for control and can answer it.
export const WatchPartyCompactPrompt = observer(
	({channelId, onOpenCallView}: {channelId: string; onOpenCallView?: () => void}) => {
		const {i18n} = useLingui();
		useEffect(() => {
			ensureWatchPartyRuntime();
		}, []);
		useEffect(() => {
			if (!onOpenCallView) return;
			return WatchPartyRuntime.registerCallViewOpener(channelId, onOpenCallView);
		}, [channelId, onOpenCallView]);
		const state = resolveCompactPromptState({
			available: WatchPartyRuntime.availability === 'available',
			hasSession: WatchPartyRuntime.hasSession,
			sessionChannelId: WatchPartyRuntime.channelId,
			channelId,
			panelMounted: WatchPartyRuntime.mountedPanels > 0,
			canOpen: onOpenCallView !== undefined,
		});
		const requests = WatchPartyRuntime.isHost ? WatchPartyRuntime.view.full.requests : [];
		const newest = state !== 'hidden' ? requests.at(-1) : undefined;
		let requesterName = '';
		if (newest) {
			const user = Users.getUser(parseVoiceParticipantIdentity(newest).userId);
			requesterName = user
				? NicknameUtils.getNickname(user, WatchPartyRuntime.guildId, channelId)
				: i18n._(WATCH_PARTY_SOMEONE_DESCRIPTOR);
		}
		return (
			<div
				role="status"
				className={styles.compactPromptRegion}
				data-flx="tetatet.watch-party.watch-party-compact-prompt.region"
			>
				{state !== 'hidden' && (
					<div className={styles.compactPrompt} data-flx="tetatet.watch-party.watch-party-compact-prompt.prompt">
						<MonitorPlayIcon
							weight="fill"
							aria-hidden={true}
							className={styles.compactPromptIcon}
							data-flx="tetatet.watch-party.watch-party-compact-prompt.monitor-play-icon"
						/>
						<span className={styles.compactPromptText} data-flx="tetatet.watch-party.watch-party-compact-prompt.text">
							{i18n._(WATCH_PARTY_IN_PROGRESS_DESCRIPTOR)}
						</span>
						{state === 'open' && (
							<Button
								small
								onClick={() => WatchPartyRuntime.openCallView()}
								data-flx="tetatet.watch-party.watch-party-compact-prompt.button.open-call-view"
							>
								{i18n._(WATCH_PARTY_OPEN_CALL_VIEW_ACTION_DESCRIPTOR)}
							</Button>
						)}
					</div>
				)}
				{newest && (
					<div className={styles.compactPrompt} data-flx="tetatet.watch-party.watch-party-compact-prompt.request">
						<span
							className={styles.compactPromptText}
							data-flx="tetatet.watch-party.watch-party-compact-prompt.text--2"
						>
							{i18n._(WATCH_PARTY_ASKS_FOR_CONTROL_DESCRIPTOR, {name: requesterName})}
						</span>
						<Button
							small
							onClick={() => WatchPartyRuntime.acceptControlRequest(newest)}
							data-flx="tetatet.watch-party.watch-party-compact-prompt.button.accept-control-request"
						>
							{i18n._(WATCH_PARTY_ACCEPT_DESCRIPTOR)}
						</Button>
						<Button
							small
							variant="secondary"
							onClick={() => WatchPartyRuntime.declineControlRequest(newest)}
							data-flx="tetatet.watch-party.watch-party-compact-prompt.button.decline-control-request"
						>
							{i18n._(WATCH_PARTY_DECLINE_DESCRIPTOR)}
						</Button>
					</div>
				)}
			</div>
		);
	},
);
