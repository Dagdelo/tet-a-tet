// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	claimSelfJoinChime,
	LOCAL_AUDIO_READY_TIMEOUT_MS,
	resetClaimedSelfJoinChimesForTest,
	waitForLocalAudioReady,
} from '@app/features/tetatet/voice/SelfJoinChime';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

beforeEach(() => {
	resetClaimedSelfJoinChimesForTest();
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('claimSelfJoinChime', () => {
	it('claims a join once per channel and connection id', () => {
		expect(claimSelfJoinChime('c1', 'conn-a')).toBe(true);
		expect(claimSelfJoinChime('c1', 'conn-a')).toBe(false);
		expect(claimSelfJoinChime('c1', 'conn-b')).toBe(true);
		expect(claimSelfJoinChime('c2', 'conn-b')).toBe(true);
	});

	it('treats every call without a connection id as a new join', () => {
		expect(claimSelfJoinChime('c1', null)).toBe(true);
		expect(claimSelfJoinChime('c1', null)).toBe(true);
	});

	it('claims a channel again after a move away with the same connection id', () => {
		expect(claimSelfJoinChime('c1', 'conn-a')).toBe(true);
		expect(claimSelfJoinChime('c2', 'conn-a')).toBe(true);
		expect(claimSelfJoinChime('c1', 'conn-a')).toBe(true);
	});
});

describe('waitForLocalAudioReady', () => {
	it('resolves when local audio is ready', async () => {
		let ready!: () => void;
		const done = vi.fn();
		void waitForLocalAudioReady(new Promise<void>((resolve) => (ready = resolve))).then(done);
		await vi.advanceTimersByTimeAsync(100);
		expect(done).not.toHaveBeenCalled();
		ready();
		await vi.advanceTimersByTimeAsync(0);
		expect(done).toHaveBeenCalledOnce();
	});

	it('resolves when local audio setup fails', async () => {
		await expect(waitForLocalAudioReady(Promise.reject(new Error('no mic')))).resolves.toBeUndefined();
	});

	it('stops waiting after the timeout', async () => {
		const done = vi.fn();
		void waitForLocalAudioReady(new Promise(() => {})).then(done);
		await vi.advanceTimersByTimeAsync(LOCAL_AUDIO_READY_TIMEOUT_MS - 1);
		expect(done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toHaveBeenCalledOnce();
	});
});
