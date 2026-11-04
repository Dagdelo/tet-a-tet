// SPDX-License-Identifier: AGPL-3.0-or-later

import {createElement, type ReactElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	media: {connected: true},
	runtime: {availability: 'available' as string, hasSession: false, openCallView: vi.fn(() => true)},
	ensure: vi.fn(),
	openStartModal: vi.fn(),
	toast: vi.fn(),
	buttons: [] as Array<ReactElement<{onClick?: () => void}>>,
}));

vi.mock('@app/features/tetatet/watch_party/WatchPartyRuntime', () => ({
	default: mocks.runtime,
	ensureWatchPartyRuntime: mocks.ensure,
}));
vi.mock('@app/features/tetatet/watch_party/WatchPartyStartModal', () => ({
	openWatchPartyStartModal: mocks.openStartModal,
}));
vi.mock('@app/features/tetatet/watch_party/WatchPartyMessages', () => ({
	WATCH_TOGETHER_DESCRIPTOR: {message: 'Watch together'},
	WATCH_PARTY_MESH_DESCRIPTOR: {message: 'Mesh'},
	WATCH_PARTY_UNSUPPORTED_DESCRIPTOR: {message: 'Unsupported'},
	WATCH_PARTY_OPEN_CALL_VIEW_DESCRIPTOR: {message: 'Open the call view'},
}));
vi.mock('@app/features/tetatet/watch_party/WatchPartyPanel.module.css', () => ({
	default: {buttonUnavailable: 'buttonUnavailable', buttonActive: 'buttonActive'},
}));
vi.mock('@app/features/tetatet/watch_party/WatchPartyVoicePanelButton.module.css', () => ({
	default: {panelButton: 'panelButton'},
}));
vi.mock('@app/features/voice/components/VoiceConnectionStatus.module.css', () => ({
	default: {mediaButton: 'mediaButton', mediaIcon: 'mediaIcon'},
}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({default: mocks.media}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: mocks.toast}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({Tooltip: ({children}: {children: ReactNode}) => children}));
vi.mock('@app/features/ui/focus_ring/FocusRing', () => ({
	default: ({children}: {children: ReactElement<{onClick?: () => void}>}) => {
		mocks.buttons.push(children);
		return children;
	},
}));
vi.mock('@lingui/react/macro', () => ({useLingui: () => ({i18n: {_: (d: {message: string}) => d.message}})}));
vi.mock('@phosphor-icons/react', () => ({MonitorPlayIcon: () => createElement('i')}));
vi.mock('react', async (importOriginal) => {
	const actual = await importOriginal<typeof import('react')>();
	return {...actual, useEffect: (effect: () => unknown) => void effect()};
});

import {WatchPartyVoicePanelButton} from '@app/features/tetatet/watch_party/WatchPartyVoicePanelButton';

const render = () => renderToStaticMarkup(createElement(WatchPartyVoicePanelButton));
const click = () => mocks.buttons[0].props.onClick?.();

describe('WatchPartyVoicePanelButton', () => {
	beforeEach(() => {
		mocks.runtime.availability = 'available';
		mocks.runtime.hasSession = false;
		mocks.runtime.openCallView.mockReset().mockReturnValue(true);
		mocks.ensure.mockReset();
		mocks.openStartModal.mockReset();
		mocks.toast.mockReset();
		mocks.buttons.length = 0;
		mocks.media.connected = true;
	});

	it('renders a labelled button in the panel button style and starts the runtime', () => {
		const markup = render();
		expect(markup).toContain('aria-label="Watch together"');
		expect(markup).toContain('mediaButton');
		expect(markup).toContain('panelButton');
		expect(markup).toContain('aria-pressed="false"');
		expect(mocks.ensure).toHaveBeenCalledTimes(1);
	});

	it('renders nothing until the call is connected', () => {
		mocks.media.connected = false;
		expect(render()).toBe('');
		expect(mocks.ensure).not.toHaveBeenCalled();
	});

	it('opens the start modal when no session runs', () => {
		render();
		click();
		expect(mocks.openStartModal).toHaveBeenCalledTimes(1);
	});

	it('opens the call view instead when a session runs, and toasts if it cannot', () => {
		mocks.runtime.hasSession = true;
		render();
		click();
		expect(mocks.runtime.openCallView).toHaveBeenCalledTimes(1);
		expect(mocks.openStartModal).not.toHaveBeenCalled();
		expect(mocks.toast).not.toHaveBeenCalled();
		mocks.runtime.openCallView.mockReturnValue(false);
		click();
		expect(mocks.toast).toHaveBeenCalledTimes(1);
	});

	it.each([
		['mesh', 'Mesh'],
		['unsupported', 'Unsupported'],
	])('is marked unavailable and does nothing when availability is %s', (availability, label) => {
		mocks.runtime.availability = availability;
		const markup = render();
		expect(markup).toContain(`aria-label="${label}"`);
		expect(markup).toContain('aria-disabled="true"');
		expect(markup).toContain('buttonUnavailable');
		click();
		expect(mocks.openStartModal).not.toHaveBeenCalled();
	});

	it('does nothing before the call is ready', () => {
		mocks.runtime.availability = 'none';
		render();
		click();
		expect(mocks.openStartModal).not.toHaveBeenCalled();
	});
});
