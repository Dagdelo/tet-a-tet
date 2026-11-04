// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: Array<any>) => any>(),
	windows: [] as Array<any>,
	trusted: true,
}));
vi.mock('electron', () => ({
	app: {on: vi.fn()},
	BrowserWindow: {getAllWindows: () => mocks.windows},
	ipcMain: {handle: (name: string, handler: (...args: Array<any>) => any) => mocks.handlers.set(name, handler)},
}));
vi.mock('@electron/common/DesktopConfig', () => ({
	getTetatetHideFromCapture: () => false,
	setTetatetHideFromCapture: vi.fn(),
}));
vi.mock('@electron/main/PrivilegedRendererDocuments', () => ({
	requirePrivilegedRendererDocumentSender: () => {
		if (!mocks.trusted) throw new Error('untrusted');
	},
}));

beforeEach(() => {
	vi.resetModules();
	mocks.handlers.clear();
	mocks.windows = [];
	mocks.trusted = true;
});

describe('capture protection runtime', () => {
	it('installs an earlier hold and releases it', async () => {
		const runtime = await import('./CaptureProtectionRuntime');
		const release = runtime.holdCaptureProtection('test');
		runtime.installCaptureProtection();
		expect(mocks.handlers.get('tetatet-capture-protection-get')?.()).toMatchObject({forced: true});
		release();
		expect(mocks.handlers.get('tetatet-capture-protection-get')?.()).toMatchObject({forced: false});
	});
	it('does not install a hold released before install', async () => {
		const runtime = await import('./CaptureProtectionRuntime');
		runtime.holdCaptureProtection('test')();
		runtime.installCaptureProtection();
		expect(mocks.handlers.get('tetatet-capture-protection-get')?.()).toMatchObject({forced: false});
	});
	it('applies a pin taken before install once', async () => {
		const runtime = await import('./CaptureProtectionRuntime');
		const window = {
			isDestroyed: () => false,
			setContentProtection: vi.fn(),
			webContents: {isDestroyed: () => false, send: vi.fn()},
		};
		mocks.windows.push(window);
		runtime.pinCaptureProtectedWindow(window as never);
		runtime.installCaptureProtection();
		expect(window.setContentProtection).toHaveBeenCalledTimes(1);
		expect(window.setContentProtection).toHaveBeenCalledWith(true);
	});
	it('rejects non-boolean values and untrusted senders', async () => {
		const runtime = await import('./CaptureProtectionRuntime');
		runtime.installCaptureProtection();
		const set = mocks.handlers.get('tetatet-capture-protection-set');
		expect(() => set?.({}, 'true')).toThrow(TypeError);
		mocks.trusted = false;
		expect(() => set?.({}, true)).toThrow('untrusted');
	});
});
