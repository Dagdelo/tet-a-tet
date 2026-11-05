// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({user: {id: '200' as string | null}}));

vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {
		get currentUserId() {
			return mocks.user.id;
		},
	},
}));

import {postEntranceSoundWithOwnRing} from '@app/features/tetatet/soundboard/speaking/OwnEntranceRing';
import SoundboardSpeaking from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';

function run(overrides: Partial<Parameters<typeof postEntranceSoundWithOwnRing>[0]> = {}) {
	return postEntranceSoundWithOwnRing({
		durationMs: 1800,
		post: vi.fn(async () => undefined),
		isStillInChannel: () => true,
		...overrides,
	});
}

describe('own entrance sound ring', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mocks.user.id = '200';
		SoundboardSpeaking.clear();
	});

	afterEach(() => {
		SoundboardSpeaking.clear();
		vi.useRealTimers();
	});

	it('rings my own avatar for exactly the sound length once the server accepts the play', async () => {
		const post = vi.fn(async () => undefined);
		await run({post});
		expect(post).toHaveBeenCalledTimes(1);
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(true);
		expect(SoundboardSpeaking.isSpeaking('100')).toBe(false);
		vi.advanceTimersByTime(1799);
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(true);
		vi.advanceTimersByTime(1);
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not ring before the server answers', async () => {
		let accept: () => void = () => {};
		const pending = run({post: () => new Promise<void>((resolve) => (accept = resolve))});
		await vi.advanceTimersByTimeAsync(500);
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
		accept();
		await pending;
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(true);
	});

	it('does not ring when the server refuses the play (throttled), and rethrows for the caller', async () => {
		const refusal = Object.assign(new Error('rate limited'), {status: 429});
		await expect(run({post: vi.fn().mockRejectedValue(refusal)})).rejects.toBe(refusal);
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not ring when I left or switched channels before the answer', async () => {
		await run({isStillInChannel: () => false});
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not ring when the call was cleared and came back while the request was out', async () => {
		let accept: () => void = () => {};
		const pending = run({post: () => new Promise<void>((resolve) => (accept = resolve))});
		SoundboardSpeaking.clear();
		accept();
		await pending;
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('does not ring without a signed-in user', async () => {
		mocks.user.id = null;
		await run();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('ends the ring and cancels its timer when the call is left', async () => {
		await run();
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(true);
		SoundboardSpeaking.clear();
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('keeps a longer overlapping soundboard ring on after the entrance ring ends', async () => {
		const end = SoundboardSpeaking.begin('200');
		await run();
		vi.advanceTimersByTime(1800);
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(true);
		end();
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
	});
});
