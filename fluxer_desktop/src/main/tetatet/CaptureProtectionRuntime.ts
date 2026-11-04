// SPDX-License-Identifier: AGPL-3.0-or-later

import os from 'node:os';
import {getTetatetHideFromCapture, setTetatetHideFromCapture} from '@electron/common/DesktopConfig';
import {requirePrivilegedRendererDocumentSender} from '@electron/main/PrivilegedRendererDocuments';
import {
	CaptureProtectionService,
	isCaptureProtectionSupported,
	parseWindowsBuild,
} from '@electron/main/tetatet/CaptureProtection';
import {app, BrowserWindow, ipcMain} from 'electron';
import log from 'electron-log';

let service: CaptureProtectionService | null = null;
const pendingPins = new Map<BrowserWindow, boolean>();
const pendingHolds = new Set<{reason: string; release?: () => void}>();

export function installCaptureProtection(): void {
	service = new CaptureProtectionService({
		supported: isCaptureProtectionSupported(process.platform, parseWindowsBuild(os.release())),
		platform: process.platform,
		initialEnabled: getTetatetHideFromCapture(),
		persist: setTetatetHideFromCapture,
		listWindows: () => BrowserWindow.getAllWindows(),
		onChange: (state) => {
			for (const window of BrowserWindow.getAllWindows()) {
				if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
					try {
						window.webContents.send('tetatet-capture-protection-changed', state);
					} catch (error) {
						log.error('[CaptureProtection] Failed to broadcast:', error);
					}
				}
			}
		},
	});
	for (const [window, protectedAlready] of pendingPins) service.pinWindow(window, protectedAlready);
	pendingPins.clear();
	for (const hold of pendingHolds) hold.release = service.hold(hold.reason);
	pendingHolds.clear();
	app.on('browser-window-created', (_event, window) => service?.attachWindow(window));
	for (const window of BrowserWindow.getAllWindows()) service.attachWindow(window);
	ipcMain.handle('tetatet-capture-protection-get', () => service?.getState());
	ipcMain.handle('tetatet-capture-protection-set', (event, enabled: unknown) => {
		requirePrivilegedRendererDocumentSender(event, 'tetatet-capture-protection-set');
		if (typeof enabled !== 'boolean') throw new TypeError('Expected a boolean');
		return service?.setEnabled(enabled);
	});
}

export function holdCaptureProtection(reason: string): () => void {
	const hold: {reason: string; release?: () => void} = {reason};
	if (service) hold.release = service.hold(reason);
	else pendingHolds.add(hold);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		pendingHolds.delete(hold);
		hold.release?.();
	};
}

export function pinCaptureProtectedWindow(window: BrowserWindow): void {
	if (service) service.pinWindow(window);
	else {
		pendingPins.set(window, false);
		if (!window.isDestroyed()) {
			try {
				window.setContentProtection(true);
				pendingPins.set(window, true);
			} catch (error) {
				log.error('[CaptureProtection] Failed to protect window:', error);
			}
		}
	}
}

export function isCaptureProtectionActive(): boolean {
	return service?.isActive() ?? false;
}
