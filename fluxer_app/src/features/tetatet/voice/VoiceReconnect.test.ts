// SPDX-License-Identifier: AGPL-3.0-or-later

import {scheduleVoiceReconnect, type VoiceReconnectTarget} from '@app/features/tetatet/voice/VoiceReconnectScheduler';
import {
	computeReconnectDelay,
	MAX_RECONNECT_ATTEMPTS,
	RECONNECT_BASE_DELAY_MS,
	RECONNECT_MAX_DELAY_MS,
	RECONNECT_WINDOW_MS,
	VoiceEngineV2AppReconnectPolicy,
} from '@app/features/voice/engine/v2/VoiceEngineV2AppReconnectPolicy';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug(): void {}
		info(): void {}
		warn(): void {}
		error(): void {}
	},
}));

const GUILD = 'guild_1';
const CHANNEL = 'channel_1';

function connectedPolicy(random: () => number = () => 0): VoiceEngineV2AppReconnectPolicy {
	const policy = new VoiceEngineV2AppReconnectPolicy(random);
	policy.setLastConnectedChannel(GUILD, CHANNEL);
	policy.resetOnConnection();
	return policy;
}

// Mirrors the effect in VoiceReconnectionManager: schedule when shouldAutoReconnect turns true,
// cancel the pending timer when it turns false or the manager unmounts.
function mountManager(policy: VoiceEngineV2AppReconnectPolicy, connect: (target: VoiceReconnectTarget) => void) {
	let cancel: (() => void) | null = null;
	let scheduled = false;
	const run = () => {
		const should = policy.shouldAutoReconnect;
		if (should === scheduled) return;
		scheduled = should;
		cancel?.();
		cancel = null;
		const target = policy.lastConnectedChannel;
		if (!should || !target) return;
		cancel = scheduleVoiceReconnect(target, {
			delayMs: policy.reconnectDelay,
			shouldReconnect: () => policy.shouldAutoReconnect,
			markAttempted: () => policy.markAttempted(),
			connect,
		});
	};
	const unsubscribe = policy.subscribe(run);
	run();
	return () => {
		unsubscribe();
		cancel?.();
	};
}

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('computeReconnectDelay', () => {
	it('doubles per attempt up to the cap and keeps jitter within the upper half', () => {
		expect(computeReconnectDelay(0, () => 0)).toBe(RECONNECT_BASE_DELAY_MS);
		expect(computeReconnectDelay(0, () => 1)).toBe(RECONNECT_BASE_DELAY_MS * 2);
		expect(computeReconnectDelay(1, () => 1)).toBe(RECONNECT_BASE_DELAY_MS * 4);
		expect(computeReconnectDelay(2, () => 0)).toBe(RECONNECT_BASE_DELAY_MS * 4);
		expect(computeReconnectDelay(10, () => 1)).toBe(RECONNECT_MAX_DELAY_MS);
		expect(computeReconnectDelay(10, () => 0)).toBe(RECONNECT_MAX_DELAY_MS / 2);
	});

	it('never goes below the base delay, so the 1 s connect throttle cannot drop a retry', () => {
		for (let attempt = 0; attempt < MAX_RECONNECT_ATTEMPTS; attempt++) {
			expect(computeReconnectDelay(attempt, () => 0)).toBeGreaterThanOrEqual(1000);
		}
	});

	it('never shrinks between attempts below the cap, whatever the jitter', () => {
		for (let attempt = 0; RECONNECT_BASE_DELAY_MS * 2 ** (attempt + 2) <= RECONNECT_MAX_DELAY_MS; attempt++) {
			expect(computeReconnectDelay(attempt + 1, () => 0)).toBeGreaterThanOrEqual(
				computeReconnectDelay(attempt, () => 1),
			);
		}
	});
});

describe('VoiceEngineV2AppReconnectPolicy', () => {
	it('advances attempts and delay together', () => {
		const policy = connectedPolicy();
		policy.setReconnectState('error');
		expect(policy.reconnectDelay).toBe(1000);
		policy.markAttempted();
		expect(policy.reconnectState.reconnectAttempts).toBe(1);
		expect(policy.reconnectDelay).toBe(2000);
		policy.setReconnectState('error');
		expect(policy.reconnectDelay).toBe(2000);
		policy.markAttempted();
		expect(policy.reconnectState.reconnectAttempts).toBe(2);
		expect(policy.reconnectDelay).toBe(4000);
	});

	it('keeps the window anchored at the first failure', () => {
		const policy = connectedPolicy();
		policy.setReconnectState('error');
		policy.markAttempted();
		vi.advanceTimersByTime(RECONNECT_WINDOW_MS);
		policy.setReconnectState('error');
		expect(policy.shouldAutoReconnect).toBe(true);
		vi.advanceTimersByTime(1);
		expect(policy.shouldAutoReconnect).toBe(false);
	});

	it('resets on success and on a user disconnect only', () => {
		const policy = connectedPolicy();
		policy.setReconnectState('error');
		policy.markAttempted();
		policy.setReconnectState('server');
		expect(policy.reconnectState.reconnectAttempts).toBe(1);
		policy.resetOnConnection();
		expect(policy.reconnectState.reconnectAttempts).toBe(0);
		expect(policy.reconnectState.reconnectWindowStart).toBeNull();

		policy.setReconnectState('error');
		policy.markAttempted();
		policy.setReconnectState('user');
		expect(policy.shouldAutoReconnect).toBe(false);
		expect(policy.reconnectState.reconnectAttempts).toBe(0);
		expect(policy.reconnectState.reconnectWindowStart).toBeNull();
	});
});

describe('reconnect lifecycle', () => {
	it('reconnects after a failed retry', () => {
		const policy = connectedPolicy();
		const connect = vi.fn(() => {
			if (connect.mock.calls.length === 1) {
				policy.setReconnectState('error');
			} else {
				policy.resetOnConnection();
			}
		});
		const unmount = mountManager(policy, connect);
		policy.setReconnectState('error');

		vi.advanceTimersByTime(999);
		expect(connect).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(connect).toHaveBeenCalledTimes(1);
		expect(connect).toHaveBeenLastCalledWith({guildId: GUILD, channelId: CHANNEL});

		vi.advanceTimersByTime(1999);
		expect(connect).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		expect(connect).toHaveBeenCalledTimes(2);
		expect(policy.reconnectState.reconnectAttempts).toBe(0);
		expect(policy.shouldAutoReconnect).toBe(false);

		vi.advanceTimersByTime(RECONNECT_WINDOW_MS);
		expect(connect).toHaveBeenCalledTimes(2);
		unmount();
	});

	it('stops at the attempt cap inside one window', () => {
		const policy = connectedPolicy();
		const connect = vi.fn(() => policy.setReconnectState('error'));
		const unmount = mountManager(policy, connect);
		policy.setReconnectState('error');

		vi.advanceTimersByTime(RECONNECT_WINDOW_MS);
		expect(connect).toHaveBeenCalledTimes(MAX_RECONNECT_ATTEMPTS);
		expect(policy.shouldAutoReconnect).toBe(false);

		vi.advanceTimersByTime(RECONNECT_WINDOW_MS * 4);
		expect(connect).toHaveBeenCalledTimes(MAX_RECONNECT_ATTEMPTS);
		unmount();
	});

	it('never connects after the user leaves', () => {
		const policy = connectedPolicy();
		const connect = vi.fn();
		const unmount = mountManager(policy, connect);
		policy.setReconnectState('error');
		vi.advanceTimersByTime(500);
		policy.setReconnectState('user');

		vi.advanceTimersByTime(RECONNECT_WINDOW_MS);
		expect(connect).not.toHaveBeenCalled();
		unmount();
	});

	it('cancels the pending timer on unmount', () => {
		const policy = connectedPolicy();
		const connect = vi.fn();
		const unmount = mountManager(policy, connect);
		policy.setReconnectState('error');
		unmount();

		vi.advanceTimersByTime(RECONNECT_WINDOW_MS);
		expect(connect).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('skips a stale timer once the policy no longer wants a reconnect', () => {
		const policy = connectedPolicy();
		const connect = vi.fn();
		const markAttempted = vi.fn();
		const onSkipped = vi.fn();
		policy.setReconnectState('error');
		scheduleVoiceReconnect(
			{guildId: GUILD, channelId: CHANNEL},
			{
				delayMs: policy.reconnectDelay,
				shouldReconnect: () => policy.shouldAutoReconnect,
				markAttempted,
				connect,
				onSkipped,
			},
		);
		policy.resetOnConnection();

		vi.advanceTimersByTime(RECONNECT_WINDOW_MS);
		expect(connect).not.toHaveBeenCalled();
		expect(markAttempted).not.toHaveBeenCalled();
		expect(onSkipped).toHaveBeenCalledTimes(1);
	});
});
