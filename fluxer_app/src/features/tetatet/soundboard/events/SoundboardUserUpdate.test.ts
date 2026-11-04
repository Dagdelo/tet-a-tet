// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	logs: [] as Array<{level: string; args: Array<unknown>}>,
	flag: {on: true},
	startSync: vi.fn(),
}));

vi.mock('@app/features/platform/utils/AppLogger', () => {
	const record =
		(level: string) =>
		(...args: Array<unknown>) => {
			mocks.logs.push({level, args});
		};
	return {
		Logger: class {
			debug = record('debug');
			info = record('info');
			warn = record('warn');
			error = record('error');
		},
	};
});
vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: vi.fn()}));
vi.mock('@app/features/i18n/utils/CommonMessageDescriptors', () => ({TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR: {id: 'try'}}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({toSoundboardError: () => ({code: null})}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardFlag', () => ({isSoundboardEnabled: () => mocks.flag.on}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardSessionSync', () => ({
	startSoundboardSessionSync: mocks.startSync,
}));

import {handleSoundboardUserUpdate} from '@app/features/tetatet/soundboard/events/SoundboardUserUpdate';
import SoundboardUserState from '@app/features/tetatet/soundboard/state/SoundboardUserState';

const context = {} as never;

function payload(revision: number, volume: number) {
	return {epoch: 'E', revision, favorites: [], pins: [], volume};
}

describe('handleSoundboardUserUpdate', () => {
	beforeEach(() => {
		mocks.logs.length = 0;
		mocks.flag.on = true;
		mocks.startSync.mockClear();
		SoundboardUserState.reset();
	});

	it('keeps the newer state when revisions arrive out of order', () => {
		handleSoundboardUserUpdate(payload(6, 60), context);
		handleSoundboardUserUpdate(payload(5, 50), context);
		expect(SoundboardUserState.revision).toBe(6);
		expect(SoundboardUserState.volume).toBe(60);
		expect(mocks.startSync).toHaveBeenCalled();
	});

	it('drops malformed payloads with a warn line that carries no payload', () => {
		const secret = 'SECRETMARKER';
		const bad: Array<unknown> = [
			{epoch: 'E', revision: 1, favorites: [], volume: 100, note: secret},
			{...payload(1, 300), note: secret},
			null,
		];
		for (const data of bad) expect(() => handleSoundboardUserUpdate(data, context)).not.toThrow();
		expect(SoundboardUserState.loaded).toBe(false);
		const warns = mocks.logs.filter((l) => l.level === 'warn');
		expect(warns).toHaveLength(3);
		expect(JSON.stringify(warns)).not.toContain(secret);
	});

	it('drops the event when the flag is off', () => {
		mocks.flag.on = false;
		handleSoundboardUserUpdate(payload(1, 40), context);
		expect(SoundboardUserState.loaded).toBe(false);
		expect(mocks.startSync).not.toHaveBeenCalled();
	});
});
