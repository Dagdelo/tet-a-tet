// SPDX-License-Identifier: AGPL-3.0-or-later

import type {CaptureProtectionApi, CaptureProtectionState} from '@electron/common/tetatet/CaptureProtectionTypes';
import {ipcRenderer} from 'electron';

export const captureProtectionApi: CaptureProtectionApi = {
	getState: () => ipcRenderer.invoke('tetatet-capture-protection-get'),
	setEnabled: (enabled) => ipcRenderer.invoke('tetatet-capture-protection-set', enabled),
	onChange: (callback) => {
		const handler = (_event: Electron.IpcRendererEvent, state: CaptureProtectionState) => callback(state);
		ipcRenderer.on('tetatet-capture-protection-changed', handler);
		return () => {
			ipcRenderer.removeListener('tetatet-capture-protection-changed', handler);
		};
	},
};
