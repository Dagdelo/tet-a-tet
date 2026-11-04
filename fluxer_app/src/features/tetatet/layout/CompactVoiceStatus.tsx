// SPDX-License-Identifier: AGPL-3.0-or-later

import {CompactCallMenu} from '@app/features/tetatet/layout/CompactCallMenu';
import {getCompactVoiceState} from '@app/features/tetatet/layout/CompactVoiceState';
import styles from '@app/features/tetatet/layout/DirectMessageStrip.module.css';
import {COMPACT_CONNECTING, COMPACT_DISCONNECTED} from '@app/features/tetatet/layout/SidebarCollapseMessages';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {SignalStrengthIcon} from '@app/features/voice/components/SignalStrengthIcon';
import {VoiceConnectionStatus} from '@app/features/voice/components/VoiceConnectionStatus';
import MediaEngine, {useMediaEngineVersion} from '@app/features/voice/engine/MediaEngineFacade';
import {VOICE_DISCONNECT_DESCRIPTOR, VOICE_IN_CHAT_DESCRIPTOR} from '@app/features/voice/utils/VoiceMessageDescriptors';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';
import {PhoneXIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';

const PING_MS_DESCRIPTOR = msg({
	message: 'Ping: {currentLatency}ms',
	comment: 'Compact latency badge on the voice control bar. {currentLatency} is an integer millisecond count.',
});
const MEASURING_LATENCY_DESCRIPTOR = msg({
	message: 'Measuring latency...',
	comment: 'Tooltip on the latency badge while voice latency is still being sampled.',
});

const STATUS_LABEL = {
	connecting: COMPACT_CONNECTING,
	connected: VOICE_IN_CHAT_DESCRIPTOR,
	disconnected: COMPACT_DISCONNECTED,
} as const;
const STATE_CLASS = {
	connecting: styles.stateConnecting,
	connected: styles.stateConnected,
	disconnected: styles.stateDisconnected,
} as const;

/**
 * Voice status for the user area while the DM list is a strip. The state comes from the same engine flags as
 * VoiceConnectionStatus. A failed attempt falls back to that component, which has the retry and dismiss buttons.
 */
export const CompactVoiceStatus = observer(function CompactVoiceStatus() {
	const {i18n} = useLingui();
	useMediaEngineVersion();
	if (MediaEngine.connectFailed) {
		return <VoiceConnectionStatus data-flx="tetatet.layout.compact-voice-status.voice-connection-status" />;
	}
	const state = getCompactVoiceState({connecting: MediaEngine.connecting, connected: MediaEngine.connected});
	const latency = MediaEngine.currentLatency;
	const statusLabel = i18n._(STATUS_LABEL[state]);
	const disconnectLabel = i18n._(VOICE_DISCONNECT_DESCRIPTOR);
	return (
		<div
			className={clsx(styles.voiceStatus, STATE_CLASS[state])}
			role="group"
			aria-label={statusLabel}
			data-state={state}
			data-flx="tetatet.layout.compact-voice-status.voice-status"
		>
			{state === 'connected' && (
				<Tooltip
					text={
						latency !== null
							? i18n._(PING_MS_DESCRIPTOR, {currentLatency: latency})
							: i18n._(MEASURING_LATENCY_DESCRIPTOR)
					}
					data-flx="tetatet.layout.compact-voice-status.tooltip"
				>
					<span className={styles.voiceSignal} data-flx="tetatet.layout.compact-voice-status.voice-signal">
						<SignalStrengthIcon
							latency={latency}
							latencyHistory={MediaEngine.latencyHistory.slice(-30)}
							size={16}
							data-flx="tetatet.layout.compact-voice-status.signal-strength-icon"
						/>
					</span>
				</Tooltip>
			)}
			<CompactCallMenu data-flx="tetatet.layout.compact-voice-status.compact-call-menu" />
			<Tooltip text={disconnectLabel} data-flx="tetatet.layout.compact-voice-status.tooltip--2">
				<button
					type="button"
					className={styles.stripButton}
					aria-label={disconnectLabel}
					onClick={async () => {
						await MediaEngine.disconnectFromVoiceChannel();
					}}
					data-flx="tetatet.layout.compact-voice-status.disconnect.button"
				>
					<PhoneXIcon
						size={18}
						weight="fill"
						aria-hidden="true"
						data-flx="tetatet.layout.compact-voice-status.phone-x-icon"
					/>
				</button>
			</Tooltip>
		</div>
	);
});
