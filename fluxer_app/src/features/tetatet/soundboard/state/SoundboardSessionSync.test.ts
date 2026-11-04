// SPDX-License-Identifier: AGPL-3.0-or-later

import {observable, runInAction} from 'mobx';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	fetchSoundboardMe: vi.fn(),
	flag: {on: true},
	pool: {foregroundConnection: null as unknown as {isReady: boolean}},
}));

vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		warn = vi.fn();
		debug = vi.fn();
	},
}));
vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: vi.fn()}));
vi.mock('@app/features/i18n/utils/CommonMessageDescriptors', () => ({TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR: {id: 'try'}}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({
	fetchSoundboardMe: mocks.fetchSoundboardMe,
	toSoundboardError: () => ({code: null}),
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardFlag', () => ({isSoundboardEnabled: () => mocks.flag.on}));
vi.mock('@app/features/gateway/transport/GatewaySessionPool', () => {
	mocks.pool.foregroundConnection = observable({isReady: false});
	return {default: mocks.pool};
});

import {
	startSoundboardSessionSync,
	stopSoundboardSessionSync,
} from '@app/features/tetatet/soundboard/state/SoundboardSessionSync';

function setReady(value: boolean): void {
	runInAction(() => {
		mocks.pool.foregroundConnection.isReady = value;
	});
}

async function settle(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('SoundboardSessionSync', () => {
	beforeEach(() => {
		mocks.fetchSoundboardMe.mockReset();
		mocks.fetchSoundboardMe.mockResolvedValue({
			server_time: 0,
			sounds: [],
			favorites: [],
			pins: [],
			volume: 100,
		});
		mocks.flag.on = true;
		setReady(false);
	});

	afterEach(() => {
		stopSoundboardSessionSync();
	});

	it('fetches @me on every false to true flip only', async () => {
		startSoundboardSessionSync();
		setReady(true);
		await settle();
		setReady(false);
		setReady(true);
		await settle();
		expect(mocks.fetchSoundboardMe).toHaveBeenCalledTimes(2);
	});

	it('does nothing for true to true', async () => {
		setReady(true);
		startSoundboardSessionSync();
		setReady(true);
		await settle();
		expect(mocks.fetchSoundboardMe).not.toHaveBeenCalled();
	});

	it('installs one reaction however often it starts', async () => {
		startSoundboardSessionSync();
		startSoundboardSessionSync();
		setReady(true);
		await settle();
		expect(mocks.fetchSoundboardMe).toHaveBeenCalledTimes(1);
	});

	it('does nothing with the flag off', async () => {
		mocks.flag.on = false;
		startSoundboardSessionSync();
		setReady(true);
		await settle();
		expect(mocks.fetchSoundboardMe).not.toHaveBeenCalled();
	});

	it('stops when asked', async () => {
		startSoundboardSessionSync();
		stopSoundboardSessionSync();
		setReady(true);
		await settle();
		expect(mocks.fetchSoundboardMe).not.toHaveBeenCalled();
	});
});
