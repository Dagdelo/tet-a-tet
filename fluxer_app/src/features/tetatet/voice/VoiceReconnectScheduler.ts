// SPDX-License-Identifier: AGPL-3.0-or-later

export interface VoiceReconnectTarget {
	guildId: string;
	channelId: string;
}

export interface VoiceReconnectHooks {
	delayMs: number;
	shouldReconnect: () => boolean;
	markAttempted: () => void;
	connect: (target: VoiceReconnectTarget) => void;
	onSkipped?: () => void;
}

// Runs one reconnect attempt after delayMs and returns a function that cancels it. The policy is
// checked again when the timer fires, so a leave or a successful join in the meantime wins. The
// attempt is counted before connecting, so a connect that fails synchronously can ask for the next one.
export function scheduleVoiceReconnect(target: VoiceReconnectTarget, hooks: VoiceReconnectHooks): () => void {
	const timerId = setTimeout(() => {
		if (!hooks.shouldReconnect()) {
			hooks.onSkipped?.();
			return;
		}
		hooks.markAttempted();
		hooks.connect(target);
	}, hooks.delayMs);
	return () => clearTimeout(timerId);
}
