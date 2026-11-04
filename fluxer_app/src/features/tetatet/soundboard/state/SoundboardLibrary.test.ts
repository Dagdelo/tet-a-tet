// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	fetchMe: vi.fn(),
	applyMe: vi.fn(),
}));

vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		warn = vi.fn();
	},
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({fetchSoundboardMe: mocks.fetchMe}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardServerClock', () => ({
	default: {serverNow: () => 0},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {applyMe: mocks.applyMe, setRefetch: vi.fn()},
}));

import SoundboardLibrary from '@app/features/tetatet/soundboard/state/SoundboardLibrary';

function me(tag: string) {
	return {sounds: [], favorites: [], pins: [], volume: 100, server_time: 0, tag} as never;
}

describe('SoundboardLibrary forced reloads', () => {
	beforeEach(() => {
		mocks.fetchMe.mockReset();
		mocks.applyMe.mockReset();
		SoundboardLibrary.reset();
	});

	it('runs one follow-up fetch for forced loads requested while a request is open', async () => {
		const settles: Array<(m: unknown) => void> = [];
		mocks.fetchMe.mockImplementation(() => new Promise((r) => settles.push(r)));
		const first = SoundboardLibrary.load(true);
		const second = SoundboardLibrary.load(true);
		const third = SoundboardLibrary.load(true);
		expect(mocks.fetchMe).toHaveBeenCalledTimes(1);
		settles[0](me('old'));
		await first;
		await vi.waitFor(() => expect(mocks.fetchMe).toHaveBeenCalledTimes(2));
		settles[1](me('new'));
		await Promise.all([second, third]);
		expect(mocks.fetchMe).toHaveBeenCalledTimes(2);
		expect(mocks.applyMe).toHaveBeenCalledTimes(2);
		expect(mocks.applyMe.mock.calls[1][0].tag).toBe('new');
	});

	it('does not refetch for a non-forced load while a request is open', async () => {
		let settle: (m: unknown) => void = () => {};
		mocks.fetchMe.mockImplementation(() => new Promise((r) => (settle = r)));
		const first = SoundboardLibrary.load();
		const second = SoundboardLibrary.load();
		settle(me('x'));
		await Promise.all([first, second]);
		expect(mocks.fetchMe).toHaveBeenCalledTimes(1);
	});

	it('drops a response that arrives after reset and lets the next account load at once', async () => {
		const settles: Array<(m: unknown) => void> = [];
		mocks.fetchMe.mockImplementation(() => new Promise((r) => settles.push(r)));
		const old = SoundboardLibrary.load(true);
		const oldFollowUp = SoundboardLibrary.load(true);
		SoundboardLibrary.reset();
		const fresh = SoundboardLibrary.load();
		expect(mocks.fetchMe).toHaveBeenCalledTimes(2);
		settles[0](me('old'));
		await Promise.all([old, oldFollowUp]);
		expect(mocks.applyMe).not.toHaveBeenCalled();
		expect(SoundboardLibrary.loaded).toBe(false);
		expect(SoundboardLibrary.loading).toBe(true);
		settles[1](me('new'));
		await fresh;
		expect(mocks.fetchMe).toHaveBeenCalledTimes(2);
		expect(mocks.applyMe).toHaveBeenCalledTimes(1);
		expect(mocks.applyMe.mock.calls[0][0].tag).toBe('new');
		expect(SoundboardLibrary.loading).toBe(false);
	});

	it('ignores a failure that arrives after reset', async () => {
		let fail: (e: unknown) => void = () => {};
		mocks.fetchMe.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
		const old = SoundboardLibrary.load(true);
		SoundboardLibrary.reset();
		fail(new Error('boom'));
		await old;
		expect(SoundboardLibrary.error).toBeNull();
	});
});
