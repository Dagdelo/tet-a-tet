// SPDX-License-Identifier: AGPL-3.0-or-later

import {resolveCompactPromptState} from '@app/features/tetatet/watch_party/WatchPartyCallView';
import {
	WATCH_PARTY_IN_PROGRESS_DESCRIPTOR,
	WATCH_PARTY_OPEN_CALL_VIEW_ACTION_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyRuntime, {ensureWatchPartyRuntime} from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {Button} from '@app/features/ui/button/Button';
import {useLingui} from '@lingui/react/macro';
import {MonitorPlayIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useEffect} from 'react';

// Shown in the compact call view, which has no room for the player.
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
			</div>
		);
	},
);
