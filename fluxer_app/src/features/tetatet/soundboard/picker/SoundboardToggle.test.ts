// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	mobile: {value: false},
	togglePopout: vi.fn(),
}));

vi.mock('@app/features/tetatet/soundboard/picker/SoundboardPickerPopout', () => ({
	toggleSoundboardPickerPopout: mocks.togglePopout,
}));
vi.mock('@app/features/ui/state/MobileLayout', () => ({
	default: {isMobileLayout: () => mocks.mobile.value},
}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug = vi.fn();
		warn = vi.fn();
		info = vi.fn();
		error = vi.fn();
	},
}));

import {ComponentBus} from '@app/features/platform/utils/ComponentBus';
import {
	isSoundboardAnchor,
	isSoundboardSheetOpen,
	registerSoundboardAnchor,
	toggleSoundboardPicker,
} from '@app/features/tetatet/soundboard/picker/SoundboardToggle';

const elementA = {id: 'a'} as unknown as HTMLElement;
const elementB = {id: 'b'} as unknown as HTMLElement;

describe('SoundboardToggle', () => {
	beforeEach(() => {
		mocks.togglePopout.mockReset();
		mocks.mobile.value = false;
	});

	it('keeps one bus listener for two anchors and toggles once per dispatch', () => {
		const unregisterA = registerSoundboardAnchor(elementA);
		const unregisterB = registerSoundboardAnchor(elementB);
		expect(ComponentBus.listenerCount('SOUNDBOARD_TOGGLE')).toBe(1);
		ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
		expect(mocks.togglePopout).toHaveBeenCalledTimes(1);
		unregisterA();
		unregisterB();
	});

	it('survives unregistering A then B', () => {
		const unregisterA = registerSoundboardAnchor(elementA);
		const unregisterB = registerSoundboardAnchor(elementB);
		unregisterA();
		ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
		expect(mocks.togglePopout).toHaveBeenCalledTimes(1);
		expect(mocks.togglePopout).toHaveBeenLastCalledWith(elementB);
		unregisterB();
		expect(ComponentBus.hasSubscribers('SOUNDBOARD_TOGGLE')).toBe(false);
		ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
		expect(mocks.togglePopout).toHaveBeenCalledTimes(1);
	});

	it('survives unregistering B then A', () => {
		const unregisterA = registerSoundboardAnchor(elementA);
		const unregisterB = registerSoundboardAnchor(elementB);
		unregisterB();
		ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
		expect(mocks.togglePopout).toHaveBeenLastCalledWith(elementA);
		unregisterA();
		expect(ComponentBus.hasSubscribers('SOUNDBOARD_TOGGLE')).toBe(false);
	});

	it('anchors to A after registering A then B and unregistering B', () => {
		const unregisterA = registerSoundboardAnchor(elementA);
		const unregisterB = registerSoundboardAnchor(elementB);
		expect(isSoundboardAnchor(elementB)).toBe(true);
		unregisterB();
		expect(isSoundboardAnchor(elementA)).toBe(true);
		ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
		expect(mocks.togglePopout).toHaveBeenCalledWith(elementA);
		unregisterA();
	});

	it('opens at the clicked anchor with its placement, and at the last anchor otherwise', () => {
		const unregisterA = registerSoundboardAnchor(elementA, 'right-end');
		const unregisterB = registerSoundboardAnchor(elementB);
		toggleSoundboardPicker(elementA);
		expect(mocks.togglePopout).toHaveBeenLastCalledWith(elementA, 'right-end');
		toggleSoundboardPicker(elementB);
		expect(mocks.togglePopout).toHaveBeenLastCalledWith(elementB);
		toggleSoundboardPicker(null);
		expect(mocks.togglePopout).toHaveBeenLastCalledWith(elementB);
		unregisterA();
		toggleSoundboardPicker(elementA);
		expect(mocks.togglePopout).toHaveBeenLastCalledWith(elementB);
		unregisterB();
	});

	it('toggles the sheet instead of the popout on a mobile layout', () => {
		mocks.mobile.value = true;
		const unregister = registerSoundboardAnchor(elementA);
		ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
		expect(isSoundboardSheetOpen()).toBe(true);
		expect(mocks.togglePopout).not.toHaveBeenCalled();
		ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
		expect(isSoundboardSheetOpen()).toBe(false);
		unregister();
	});

	it('ignores a second call of the same unregister function', () => {
		const unregisterA = registerSoundboardAnchor(elementA);
		const unregisterB = registerSoundboardAnchor(elementB);
		unregisterA();
		unregisterA();
		expect(ComponentBus.listenerCount('SOUNDBOARD_TOGGLE')).toBe(1);
		unregisterB();
		expect(ComponentBus.hasSubscribers('SOUNDBOARD_TOGGLE')).toBe(false);
	});
});
