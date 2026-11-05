// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UpdaterEvent} from '@app/types/electron.d';
import type {DesktopUpdateState} from '@fluxer/desktop_ipc/src/ModuleContract';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

// The desktop shell loads this web app from the server, so a v1.2.0 shell runs today's renderer.
// These fixtures use only what v1.2.0 exposes on `window.electron`: `desktopUpdate` (state, start,
// onStateChanged), `onUpdaterEvent`, `updaterCheck`, `getDesktopInfo` and `openExternal`. The
// DesktopUpdateState and UpdaterEvent shapes below are identical in the v1.2.0 tag
// (packages/desktop_ipc/src/ModuleContract.ts, fluxer_app/src/types/electron.d.ts).
// The fixture leaves out `desktopModules`, `updaterDownload` and `updaterInstall`, so the run also
// shows the prompt needs none of them.
const V120_UPDATE_STATE = {available: true, updating: false, replacesShell: true} satisfies DesktopUpdateState;
const V120_MINIMAL_STATE = {available: true} satisfies DesktopUpdateState;
const V120_UPDATING_STATE = {available: false, updating: true, replacesShell: false} satisfies DesktopUpdateState;
const V120_AVAILABLE_EVENT = {type: 'available', context: 'background', version: '1.4.0'} satisfies UpdaterEvent;

const shell = vi.hoisted(() => ({
	state: {available: false} as {available: boolean; updating?: boolean; replacesShell?: boolean},
	stateListener: null as ((state: unknown) => void) | null,
	eventListener: null as ((event: unknown) => void) | null,
	start: vi.fn(async () => {}),
	updaterCheck: vi.fn(async () => {}),
}));

vi.mock('@app/features/platform/utils/ClientInfo', () => ({
	getClientInfo: async () => ({desktopVersion: '1.2.0', desktopChannel: 'stable'}),
}));
vi.mock('@app/features/platform/utils/MobXPersistence', () => ({flushPendingPersistWrites: () => {}}));
vi.mock('@app/features/platform/state/ProtectedWebStorage', () => ({
	getProtectedCacheStorage: () => null,
	getProtectedLocalStorage: () => null,
}));
vi.mock('@app/features/platform/service_worker/WorkerCacheCleanup', () => ({WORKER_NAVIGATION_CACHE_PREFIX: 'x'}));
vi.mock('@app/features/app/state/RuntimeConfig', () => ({default: {getSnapshotOrNull: () => null}}));
vi.mock('@app/features/app/state/WebUpdateHost', () => ({isWebUpdateHost: () => false}));
vi.mock('@app/features/updater/commands/UpdaterModalCommands', () => ({}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug() {}
		info() {}
		warn() {}
		error() {}
	},
}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({
	getElectronAPI: () => (globalThis as {window?: {electron?: unknown}}).window?.electron ?? null,
	isDesktop: () => (globalThis as {window?: {electron?: unknown}}).window?.electron !== undefined,
	isElectron: () => (globalThis as {window?: {electron?: unknown}}).window?.electron !== undefined,
	openExternalUrl: async () => {},
	downloadWithNative: async () => 'unavailable',
}));

function installV120Shell(): void {
	const electron = {
		platform: 'win32',
		getDesktopInfo: async () => ({}),
		onUpdaterEvent: (listener: (event: unknown) => void) => {
			shell.eventListener = listener;
			return () => {
				shell.eventListener = null;
			};
		},
		updaterCheck: shell.updaterCheck,
		desktopUpdate: {
			state: async () => shell.state,
			start: shell.start,
			onStateChanged: (listener: (state: unknown) => void) => {
				shell.stateListener = listener;
				return () => {
					shell.stateListener = null;
				};
			},
		},
	};
	const eventTarget = {addEventListener: () => {}, removeEventListener: () => {}};
	vi.stubGlobal('window', {
		...eventTarget,
		electron,
		location: {host: 'chat.tetatet.app.br'},
		setInterval,
		clearInterval,
		setTimeout,
		clearTimeout,
	});
	vi.stubGlobal('document', {...eventTarget, visibilityState: 'visible', querySelector: () => null});
}

async function loadPrompt() {
	vi.resetModules();
	const [{default: updater}, {default: prompt}] = await Promise.all([
		import('@app/features/app/state/Updater'),
		import('@app/features/tetatet/updater/DesktopUpdatePromptState'),
	]);
	await vi.waitFor(() => expect(updater.currentVersion).toBe('1.2.0'));
	return {updater, prompt};
}

describe('desktop update prompt with a v1.2.0 shell', () => {
	beforeEach(() => {
		shell.state = {available: false};
		shell.stateListener = null;
		shell.eventListener = null;
		shell.start.mockReset();
		shell.start.mockResolvedValue(undefined);
		shell.updaterCheck.mockReset();
		shell.updaterCheck.mockResolvedValue(undefined);
		installV120Shell();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('shows when the v1.2.0 shell state read at startup says an update is available', async () => {
		shell.state = V120_UPDATE_STATE;
		const {updater, prompt} = await loadPrompt();
		await vi.waitFor(() => expect(prompt.visible).toBe(true));
		updater.dispose();
	});

	it('shows for a state with only the field v1.2.0 always sends', async () => {
		shell.state = V120_MINIMAL_STATE;
		const {updater, prompt} = await loadPrompt();
		await vi.waitFor(() => expect(prompt.visible).toBe(true));
		updater.dispose();
	});

	it('follows state changes pushed through onStateChanged', async () => {
		const {updater, prompt} = await loadPrompt();
		expect(prompt.visible).toBe(false);
		shell.stateListener?.(V120_UPDATE_STATE);
		expect(prompt.visible).toBe(true);
		shell.stateListener?.(V120_UPDATING_STATE);
		expect(prompt.visible).toBe(false);
		updater.dispose();
	});

	it('reads the version from the v1.2.0 "available" updater event and hides a same-version report', async () => {
		const {updater, prompt} = await loadPrompt();
		shell.stateListener?.(V120_UPDATE_STATE);
		shell.eventListener?.(V120_AVAILABLE_EVENT);
		expect(prompt.availableVersion).toBe('1.4.0');
		expect(prompt.visible).toBe(true);
		shell.eventListener?.({...V120_AVAILABLE_EVENT, version: '1.2.0'});
		expect(prompt.visible).toBe(false);
		updater.dispose();
	});

	it('"Update now" reaches the v1.2.0 desktopUpdate.start call', async () => {
		shell.state = V120_UPDATE_STATE;
		const {updater, prompt} = await loadPrompt();
		await vi.waitFor(() => expect(prompt.visible).toBe(true));
		await prompt.updateNow();
		expect(shell.start).toHaveBeenCalledTimes(1);
		updater.dispose();
	});
});
