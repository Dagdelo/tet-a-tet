// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	registered: [] as Array<[unknown, () => void]>,
	persisted: [] as Array<Array<unknown>>,
}));

vi.mock('@app/features/app/state/ResettableStates', () => ({
	ResettableStates: {register: (store: unknown, reset: () => void) => mocks.registered.push([store, reset])},
}));
vi.mock('@app/features/platform/utils/MobXPersistence', () => ({
	makePersistent: (...args: Array<unknown>) => mocks.persisted.push(args),
}));
vi.mock('@app/features/platform/utils/StoreInitialization', () => ({
	initializeStore: (_store: unknown, init: () => void) => init(),
}));

import SoundboardListenerPrefs from '@app/features/tetatet/soundboard/state/SoundboardListenerPrefs';
import SoundboardPickerState from '@app/features/tetatet/soundboard/state/SoundboardPickerState';

describe('SoundboardPickerState local recents', () => {
	beforeEach(() => {
		SoundboardPickerState.reset();
	});

	it('keeps the later play time per sound', () => {
		SoundboardPickerState.noteLocalPlay('1', 100);
		SoundboardPickerState.noteLocalPlay('2', 200);
		SoundboardPickerState.noteLocalPlay('1', 50);
		expect(SoundboardPickerState.localRecent.get('1')).toBe(100);
		SoundboardPickerState.noteLocalPlay('1', 300);
		expect(SoundboardPickerState.localRecent.get('1')).toBe(300);
		expect(SoundboardPickerState.localRecent.size).toBe(2);
	});

	it('clears local recents on invalidate and invalidates tokens', () => {
		const token = SoundboardPickerState.begin();
		SoundboardPickerState.noteLocalPlay('1', 100);
		SoundboardPickerState.invalidate();
		expect(SoundboardPickerState.localRecent.size).toBe(0);
		expect(SoundboardPickerState.isCurrent(token)).toBe(false);
	});

	it('does not clear local recents when a picker begins', () => {
		SoundboardPickerState.noteLocalPlay('1', 100);
		SoundboardPickerState.begin();
		expect(SoundboardPickerState.localRecent.get('1')).toBe(100);
	});

	it('drops the previous account local recents through the registered account reset', () => {
		expect(mocks.registered).toHaveLength(1);
		const [store, reset] = mocks.registered[0];
		expect(store).toBe(SoundboardPickerState);
		SoundboardPickerState.noteLocalPlay('1', 100);
		SoundboardPickerState.disablePersonal();
		reset();
		expect(SoundboardPickerState.localRecent.size).toBe(0);
		expect(SoundboardPickerState.personalAllowed).toBe(true);
	});
});

describe('SoundboardListenerPrefs picker sort', () => {
	it('defaults to recent, persists the key and changes', () => {
		expect(SoundboardListenerPrefs.pickerSort).toBe('recent');
		expect(mocks.persisted).toContainEqual([
			SoundboardListenerPrefs,
			'TetatetSoundboardListener',
			['mutedSoundIds', 'pickerSort'],
		]);
		SoundboardListenerPrefs.setPickerSort('trending');
		expect(SoundboardListenerPrefs.pickerSort).toBe('trending');
		SoundboardListenerPrefs.setPickerSort('recent');
	});
});
