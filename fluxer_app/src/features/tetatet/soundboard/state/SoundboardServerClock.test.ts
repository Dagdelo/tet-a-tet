// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardMeResponse} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const fetchSoundboardMe = vi.hoisted(() => vi.fn());

vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {applyMe: vi.fn(), setRefetch: vi.fn(), volume: 100},
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({fetchSoundboardMe}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		info = vi.fn();
		warn = vi.fn();
		debug = vi.fn();
	},
}));

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';

function me(serverTime: number): SoundboardMeResponse {
	return {server_time: serverTime, sounds: [], favorites: [], pins: [], volume: 100};
}

describe('SoundboardServerClock', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		SoundboardServerClock.reset();
		fetchSoundboardMe.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('falls back to the local clock before any sample', () => {
		expect(SoundboardServerClock.hasSample()).toBe(false);
		expect(SoundboardServerClock.serverNow()).toBe(Date.now());
	});

	it('keeps the sample with the lowest RTT', () => {
		SoundboardServerClock.sample(1_000_500, 1_000_000, 1_000_400);
		SoundboardServerClock.sample(1_003_000, 1_000_000, 1_000_100);
		SoundboardServerClock.sample(1_000_000, 1_000_000, 1_000_900);
		expect(SoundboardServerClock.serverNow() - Date.now()).toBe(1_003_000 - 1_000_050);
	});

	it.each([1000, -1000])('tracks a %i ms server skew within 10 ms', (skew) => {
		const t0 = Date.now();
		const t1 = t0 + 40;
		SoundboardServerClock.sample(t0 + 20 + skew, t0, t1);
		vi.setSystemTime(t0 + 5000);
		expect(Math.abs(SoundboardServerClock.serverNow() - (Date.now() + skew))).toBeLessThan(10);
	});

	it('makes one call for three concurrent callers and none afterwards', async () => {
		fetchSoundboardMe.mockResolvedValue(me(Date.now() + 1000));
		const results = await Promise.all([
			SoundboardServerClock.ensureSample(),
			SoundboardServerClock.ensureSample(),
			SoundboardServerClock.ensureSample(),
		]);
		expect(results).toEqual([true, true, true]);
		expect(fetchSoundboardMe).toHaveBeenCalledTimes(1);
		await expect(SoundboardServerClock.ensureSample()).resolves.toBe(true);
		expect(fetchSoundboardMe).toHaveBeenCalledTimes(1);
	});

	it('forces a new sample after an account transition', async () => {
		fetchSoundboardMe.mockResolvedValue(me(Date.now() + 1000));
		await SoundboardServerClock.ensureSample();
		expect(SoundboardServerClock.hasSample()).toBe(true);

		ResettableStates.prepareForAccountTransition('account-switch');
		expect(SoundboardServerClock.hasSample()).toBe(false);
		expect(SoundboardServerClock.serverNow()).toBe(Date.now());

		await expect(SoundboardServerClock.ensureSample()).resolves.toBe(true);
		expect(fetchSoundboardMe).toHaveBeenCalledTimes(2);
	});

	it('drops a response that arrives after an account transition', async () => {
		let resolveMe: (value: SoundboardMeResponse) => void = () => {};
		fetchSoundboardMe.mockReturnValueOnce(new Promise((resolve) => (resolveMe = resolve)));
		const pending = SoundboardServerClock.ensureSample();
		ResettableStates.prepareForAccountTransition('logout');
		resolveMe(me(Date.now() + 1000));
		await expect(pending).resolves.toBe(false);
		expect(SoundboardServerClock.hasSample()).toBe(false);
	});

	it('resolves false for every caller when the call fails, then retries', async () => {
		fetchSoundboardMe.mockRejectedValueOnce(new Error('boom'));
		const results = await Promise.all([SoundboardServerClock.ensureSample(), SoundboardServerClock.ensureSample()]);
		expect(results).toEqual([false, false]);
		expect(SoundboardServerClock.hasSample()).toBe(false);
		expect(fetchSoundboardMe).toHaveBeenCalledTimes(1);

		fetchSoundboardMe.mockResolvedValueOnce(me(Date.now()));
		await expect(SoundboardServerClock.ensureSample()).resolves.toBe(true);
		expect(fetchSoundboardMe).toHaveBeenCalledTimes(2);
	});
});
