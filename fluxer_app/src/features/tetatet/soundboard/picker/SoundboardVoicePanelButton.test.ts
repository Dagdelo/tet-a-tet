// SPDX-License-Identifier: AGPL-3.0-or-later

import {createElement, type ReactElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	flag: {on: true},
	mobile: {value: false},
	canUse: {value: true},
	media: {
		connected: true,
		channelId: '300' as string | null,
		guildId: '700' as string | null,
		connectionId: 'conn-1' as string | null,
	},
	togglePopout: vi.fn(),
	startSession: vi.fn(),
	elements: [] as Array<unknown>,
	buttons: [] as Array<ReactElement<{onClick?: () => void}>>,
	cleanups: [] as Array<() => void>,
}));

// Server rendering skips refs and effects. These two stand-ins give each button an element and run its
// effects as it renders, so the anchor registration and the click handler run the way they do on a mounted page.
vi.mock('react', async (importOriginal) => {
	const actual = await importOriginal<typeof import('react')>();
	return {
		...actual,
		useState: (initial: unknown) =>
			initial === null ? [mocks.elements.shift() ?? null, () => {}] : actual.useState(initial as never),
		useEffect: (effect: () => (() => void) | undefined) => {
			const cleanup = effect();
			if (typeof cleanup === 'function') mocks.cleanups.push(cleanup);
		},
	};
});
vi.mock('@app/features/tetatet/soundboard/picker/SoundboardPickerPopout', () => ({
	toggleSoundboardPickerPopout: mocks.togglePopout,
}));
vi.mock('@app/features/tetatet/soundboard/playback/SoundboardCallSession', () => ({
	startSoundboardCallSession: mocks.startSession,
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardFlag', () => ({isSoundboardEnabled: () => mocks.flag.on}));
vi.mock('@app/features/tetatet/soundboard/picker/SoundboardPickerSheet', () => ({SoundboardPickerSheet: () => null}));
vi.mock('@app/features/voice/components/VoiceConnectionStatus.module.css', () => ({
	default: {mediaButton: 'mediaButton', mediaIcon: 'mediaIcon'},
}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_TITLE_DESCRIPTOR: {message: 'Soundboard'},
}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({default: mocks.media}));
vi.mock('@app/features/permissions/state/Permission', () => ({default: {can: () => mocks.canUse.value}}));
vi.mock('@app/features/ui/state/MobileLayout', () => ({default: {isMobileLayout: () => mocks.mobile.value}}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({
	Tooltip: ({children}: {children: ReactNode}) => children,
}));
vi.mock('@app/features/ui/focus_ring/FocusRing', () => ({
	default: ({children}: {children: ReactElement<{onClick?: () => void}>}) => {
		mocks.buttons.push(children);
		return children;
	},
}));
vi.mock('@lingui/react/macro', () => ({useLingui: () => ({i18n: {_: (d: {message: string}) => d.message}})}));
vi.mock('@phosphor-icons/react', () => ({MusicNotesIcon: () => createElement('i')}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug = vi.fn();
		warn = vi.fn();
		info = vi.fn();
		error = vi.fn();
	},
}));

import {ComponentBus} from '@app/features/platform/utils/ComponentBus';
import {SoundboardButton} from '@app/features/tetatet/soundboard/picker/SoundboardButton';
import {SoundboardVoicePanelButton} from '@app/features/tetatet/soundboard/picker/SoundboardVoicePanelButton';

const barElement = {id: 'call-bar'} as unknown as HTMLElement;
const panelElement = {id: 'voice-panel'} as unknown as HTMLElement;

function mountPanel(): string {
	mocks.elements.push(panelElement);
	return renderToStaticMarkup(createElement(SoundboardVoicePanelButton));
}

function mountBar(): string {
	mocks.elements.push(barElement);
	return renderToStaticMarkup(createElement(SoundboardButton));
}

describe('SoundboardVoicePanelButton', () => {
	beforeEach(() => {
		mocks.flag.on = true;
		mocks.mobile.value = false;
		mocks.canUse.value = true;
		mocks.media.connected = true;
		mocks.media.guildId = '700';
		mocks.elements.length = 0;
		mocks.buttons.length = 0;
		mocks.togglePopout.mockReset();
		mocks.startSession.mockReset();
	});

	afterEach(() => {
		for (const cleanup of mocks.cleanups.splice(0)) cleanup();
	});

	describe('visibility', () => {
		it('renders nothing while the feature flag is off', () => {
			mocks.flag.on = false;
			expect(mountPanel()).toBe('');
			expect(ComponentBus.hasSubscribers('SOUNDBOARD_TOGGLE')).toBe(false);
		});

		it('renders nothing when no call is active', () => {
			mocks.media.connected = false;
			expect(mountPanel()).toBe('');
			expect(ComponentBus.hasSubscribers('SOUNDBOARD_TOGGLE')).toBe(false);
		});

		it('renders nothing in a community call without the soundboard permission', () => {
			mocks.canUse.value = false;
			expect(mountPanel()).toBe('');
		});

		it('renders a labelled panel-styled button in a call', () => {
			const markup = mountPanel();
			expect(markup).toContain('aria-label="Soundboard"');
			expect(markup).toContain('aria-haspopup="dialog"');
			expect(markup).toContain('mediaButton');
		});

		it('renders in a direct call without a permission check', () => {
			mocks.media.guildId = null;
			mocks.canUse.value = false;
			expect(mountPanel()).toContain('aria-label="Soundboard"');
		});
	});

	describe('opening the picker', () => {
		it('opens the shared popout next to the panel through the shared toggle', () => {
			mountPanel();
			mocks.buttons[0].props.onClick?.();
			expect(mocks.togglePopout).toHaveBeenCalledTimes(1);
			expect(mocks.togglePopout).toHaveBeenCalledWith(panelElement, 'right-end');
		});

		it('keeps the default placement when the call bar button is clicked', () => {
			mountBar();
			mountPanel();
			mocks.buttons[0].props.onClick?.();
			expect(mocks.togglePopout).toHaveBeenCalledTimes(1);
			expect(mocks.togglePopout).toHaveBeenCalledWith(barElement);
		});

		it('starts the same call session as the call bar button', () => {
			mountPanel();
			expect(mocks.startSession).toHaveBeenCalledTimes(1);
		});

		it('opens exactly one picker for the keybind while both buttons are mounted', () => {
			mountBar();
			mountPanel();
			ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
			expect(mocks.togglePopout).toHaveBeenCalledTimes(1);
		});

		it('opens neither popout on a mobile layout', () => {
			mocks.mobile.value = true;
			mountBar();
			mountPanel();
			ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
			expect(mocks.togglePopout).not.toHaveBeenCalled();
		});
	});

	describe('subscriptions', () => {
		it('adds no second SOUNDBOARD_TOGGLE subscription when both buttons are mounted', () => {
			mountBar();
			expect(ComponentBus.listenerCount('SOUNDBOARD_TOGGLE')).toBe(1);
			mountPanel();
			expect(ComponentBus.listenerCount('SOUNDBOARD_TOGGLE')).toBe(1);
		});

		it('keeps the subscription until the last button unmounts', () => {
			mountBar();
			mountPanel();
			const [releaseBar, releasePanel] = mocks.cleanups.splice(0);
			releaseBar();
			expect(ComponentBus.listenerCount('SOUNDBOARD_TOGGLE')).toBe(1);
			ComponentBus.dispatch('SOUNDBOARD_TOGGLE');
			expect(mocks.togglePopout).toHaveBeenCalledTimes(1);
			releasePanel();
			expect(ComponentBus.hasSubscribers('SOUNDBOARD_TOGGLE')).toBe(false);
		});
	});
});
