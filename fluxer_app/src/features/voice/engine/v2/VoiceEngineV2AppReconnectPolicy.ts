// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {Store} from '@app/features/voice/engine/Store';
import type {Subscription} from 'rxjs';

const logger = new Logger('VoiceEngineV2AppReconnectPolicy');
export const RECONNECT_WINDOW_MS = 30000;
export const MAX_RECONNECT_ATTEMPTS = 5;
export const RECONNECT_BASE_DELAY_MS = 1000;
export const RECONNECT_MAX_DELAY_MS = 8000;

// The shortest delay is RECONNECT_BASE_DELAY_MS so a retry never lands inside VoiceConnectionThrottle's 1 s
// window, where startConnection would drop it without reporting a failure.
export function computeReconnectDelay(attempt: number, random: () => number = Math.random): number {
	const floor = Math.min(RECONNECT_MAX_DELAY_MS / 2, RECONNECT_BASE_DELAY_MS * 2 ** attempt);
	return Math.round(floor + random() * floor);
}

export interface VoiceEngineV2AppReconnectState {
	lastConnectedGuildId: string | null;
	lastConnectedChannelId: string | null;
	shouldReconnect: boolean;
	disconnectReason: 'user' | 'error' | 'server' | null;
	lastDisconnectTime: number | null;
	reconnectWindowStart: number | null;
	reconnectAttempts: number;
	nextReconnectDelay: number;
}

const initialReconnectState: VoiceEngineV2AppReconnectState = {
	lastConnectedGuildId: null,
	lastConnectedChannelId: null,
	shouldReconnect: false,
	disconnectReason: null,
	lastDisconnectTime: null,
	reconnectWindowStart: null,
	reconnectAttempts: 0,
	nextReconnectDelay: RECONNECT_BASE_DELAY_MS,
};

export class VoiceEngineV2AppReconnectPolicy extends Store {
	reconnectState: VoiceEngineV2AppReconnectState = initialReconnectState;
	private reconnectTimerSub: Subscription | null = null;

	constructor(private readonly random: () => number = Math.random) {
		super();
	}

	get shouldAutoReconnect(): boolean {
		const r = this.reconnectState;
		if (r.disconnectReason === 'user') return false;
		if (!r.shouldReconnect) return false;
		if (!r.lastConnectedGuildId || !r.lastConnectedChannelId) return false;
		if (r.reconnectWindowStart && Date.now() - r.reconnectWindowStart > RECONNECT_WINDOW_MS) return false;
		if (r.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) return false;
		return true;
	}

	get reconnectDelay(): number {
		return this.reconnectState.nextReconnectDelay;
	}

	get lastConnectedChannel(): {
		guildId: string;
		channelId: string;
	} | null {
		const r = this.reconnectState;
		if (r.lastConnectedGuildId && r.lastConnectedChannelId) {
			return {
				guildId: r.lastConnectedGuildId,
				channelId: r.lastConnectedChannelId,
			};
		}
		return null;
	}

	setLastConnectedChannel(guildId: string | null, channelId: string): void {
		this.update(() => {
			this.reconnectState = {
				...this.reconnectState,
				lastConnectedGuildId: guildId,
				lastConnectedChannelId: channelId,
			};
		});
	}

	setReconnectState(reason: 'user' | 'error' | 'server'): void {
		const shouldReconnect = reason === 'error';
		const now = Date.now();
		this.update(() => {
			const r = this.reconnectState;
			if (reason === 'user') {
				this.reconnectState = {
					...r,
					shouldReconnect,
					disconnectReason: reason,
					lastDisconnectTime: now,
					reconnectWindowStart: null,
					reconnectAttempts: 0,
					nextReconnectDelay: RECONNECT_BASE_DELAY_MS,
				};
				return;
			}
			const opensWindow = shouldReconnect && r.reconnectWindowStart === null;
			this.reconnectState = {
				...r,
				shouldReconnect,
				disconnectReason: reason,
				lastDisconnectTime: now,
				reconnectWindowStart: opensWindow ? now : r.reconnectWindowStart,
				nextReconnectDelay: opensWindow
					? computeReconnectDelay(r.reconnectAttempts, this.random)
					: r.nextReconnectDelay,
			};
		});
		logger.debug('Reconnect state updated', {reason, shouldReconnect});
	}

	resetOnConnection(): void {
		this.update(() => {
			this.reconnectState = {
				...this.reconnectState,
				reconnectWindowStart: null,
				reconnectAttempts: 0,
				nextReconnectDelay: RECONNECT_BASE_DELAY_MS,
				shouldReconnect: false,
			};
		});
		this.clearReconnectTimer();
	}

	markAttempted(): void {
		this.update(() => {
			const reconnectAttempts = this.reconnectState.reconnectAttempts + 1;
			this.reconnectState = {
				...this.reconnectState,
				shouldReconnect: false,
				reconnectAttempts,
				nextReconnectDelay: computeReconnectDelay(reconnectAttempts, this.random),
			};
		});
	}

	forgetChannel(channelId: string): void {
		if (this.reconnectState.lastConnectedChannelId !== channelId) {
			return;
		}
		this.clearReconnectTimer();
		this.update(() => {
			this.reconnectState = initialReconnectState;
		});
	}

	private clearReconnectTimer(): void {
		this.reconnectTimerSub?.unsubscribe();
		this.reconnectTimerSub = null;
	}

	cleanup(): void {
		this.clearReconnectTimer();
	}
}
