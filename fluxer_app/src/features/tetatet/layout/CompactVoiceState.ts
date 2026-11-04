// SPDX-License-Identifier: AGPL-3.0-or-later

export type CompactVoiceState = 'connecting' | 'connected' | 'disconnected';

/** Same order as VoiceConnectionStatus: connecting wins, then connected, anything else is disconnected. */
export function getCompactVoiceState({
	connecting,
	connected,
}: {
	connecting: boolean;
	connected: boolean;
}): CompactVoiceState {
	if (connecting) return 'connecting';
	if (connected) return 'connected';
	return 'disconnected';
}
