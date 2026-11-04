// SPDX-License-Identifier: AGPL-3.0-or-later

import {expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: Array<any>) => any>(),
	active: false,
	request: null as any,
}));
vi.mock('electron', () => ({
	BrowserWindow: {getAllWindows: () => [{isDestroyed: () => false, getMediaSourceId: () => 'window:1:0'}]},
	desktopCapturer: {getSources: vi.fn(async () => [{id: 'window:1:0', name: 'tetatet'}])},
	ipcMain: {
		handle: (name: string, handler: (...args: Array<any>) => any) => mocks.handlers.set(name, handler),
		on: (name: string, handler: (...args: Array<any>) => any) => mocks.handlers.set(name, handler),
	},
	screen: {getAllDisplays: () => []},
}));
vi.mock('@electron/main/LinuxSession', () => ({isWaylandSession: () => false}));
vi.mock('@electron/main/tetatet/CaptureProtectionRuntime', () => ({isCaptureProtectionActive: () => mocks.active}));
vi.mock('@electron/main/WindowsScreenCaptureGuard', () => ({startWindowsScreenCaptureGuardForSource: vi.fn()}));
vi.mock('@electron/main/WindowsWindowCaptureItemReuse', () => ({reuseWindowsCaptureItemsForSource: vi.fn()}));

it('refuses a cached own window when protection is enabled after enumeration', async () => {
	vi.useFakeTimers();
	try {
		const {registerDisplayMediaHandlers, registerDisplayMediaRequestHandler} = await import('../DisplayMedia');
		registerDisplayMediaHandlers();
		const sender = {id: 1, send: vi.fn(), isDestroyed: () => false};
		const session = {
			setDisplayMediaRequestHandler: (handler: any) => {
				mocks.request = handler;
			},
		};
		registerDisplayMediaRequestHandler(session as never, sender as never);
		const callback = vi.fn();
		mocks.request({videoRequested: true}, callback);
		const requestId = sender.send.mock.calls[0][1];
		await mocks.handlers.get('get-desktop-sources')?.({sender}, ['window', 'screen'], requestId);
		mocks.active = true;
		await mocks.handlers.get('select-display-media-source')?.({sender}, requestId, 'window:1:0', false);
		expect(callback).toHaveBeenCalledOnce();
		expect(callback).toHaveBeenCalledWith({});
	} finally {
		vi.useRealTimers();
	}
});
