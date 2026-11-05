// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const STATE_PATH = '@app/features/tetatet/updater/DesktopUpdatePromptState';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const shared = await vi.hoisted(async () => {
	const {observable} = await import('mobx');
	const applyUpdate = vi.fn(async () => {});
	return {
		desktop: true,
		storage: new Map<string, string>(),
		storageBroken: false,
		applyUpdate,
		openExternalUrl: vi.fn(async (_url: string) => {}),
		updater: observable.object(
			{
				desktopUpdateAvailable: false,
				desktopUpdateInProgress: false,
				displayVersion: null as string | null,
				currentVersion: '1.2.0' as string | null,
				applyUpdate: () => applyUpdate(),
			},
			{applyUpdate: false},
		),
	};
});

vi.mock('@app/features/app/state/Updater', () => ({default: shared.updater}));
vi.mock('@app/features/platform/state/ProtectedWebStorage', () => ({
	getProtectedLocalStorage: () => {
		if (shared.storageBroken) {
			throw new Error('storage is blocked');
		}
		return {
			getItem: (key: string) => shared.storage.get(key) ?? null,
			setItem: (key: string, value: string) => {
				shared.storage.set(key, value);
			},
		};
	},
}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug() {}
		info() {}
		warn() {}
		error() {}
	},
}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({
	isDesktop: () => shared.desktop,
	openExternalUrl: (url: string) => shared.openExternalUrl(url),
}));

interface FakeUpdater {
	desktopUpdateAvailable: boolean;
	desktopUpdateInProgress: boolean;
	displayVersion: string | null;
	currentVersion: string | null;
}

async function load() {
	vi.resetModules();
	const {default: prompt} = await import(STATE_PATH);
	const fake: FakeUpdater = shared.updater;
	fake.desktopUpdateAvailable = false;
	fake.desktopUpdateInProgress = false;
	fake.displayVersion = null;
	fake.currentVersion = '1.2.0';
	return {prompt, updater: fake};
}

async function loadWithUpdate(version: string | null = '1.4.0') {
	const loaded = await load();
	loaded.updater.desktopUpdateAvailable = true;
	loaded.updater.displayVersion = version;
	return loaded;
}

describe('desktop update prompt state', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
		shared.desktop = true;
		shared.storage.clear();
		shared.storageBroken = false;
		shared.applyUpdate.mockReset();
		shared.applyUpdate.mockResolvedValue(undefined);
		shared.openExternalUrl.mockReset();
		shared.openExternalUrl.mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('shows when the desktop update is available', async () => {
		const {prompt} = await loadWithUpdate();
		expect(prompt.visible).toBe(true);
		expect(prompt.availableVersion).toBe('1.4.0');
	});

	it('stays hidden until an update is available', async () => {
		const {prompt, updater} = await load();
		expect(prompt.visible).toBe(false);
		updater.desktopUpdateAvailable = true;
		expect(prompt.visible).toBe(true);
	});

	it('stays hidden in the browser, even with an update flagged', async () => {
		shared.desktop = false;
		const {prompt} = await loadWithUpdate();
		expect(prompt.visible).toBe(false);
	});

	it('hides during an update in progress and returns if it fails to start', async () => {
		const {prompt, updater} = await loadWithUpdate();
		updater.desktopUpdateInProgress = true;
		expect(prompt.visible).toBe(false);
		updater.desktopUpdateInProgress = false;
		expect(prompt.visible).toBe(true);
	});

	it('hides when the reported version is not newer than the running one', async () => {
		const {prompt, updater} = await loadWithUpdate('1.2.0');
		expect(prompt.visible).toBe(false);
		updater.displayVersion = '1.1.0';
		expect(prompt.visible).toBe(false);
		updater.displayVersion = '1.2.1';
		expect(prompt.visible).toBe(true);
	});

	it('shows for an update whose version the shell did not report', async () => {
		const {prompt} = await loadWithUpdate(null);
		expect(prompt.visible).toBe(true);
	});

	it('does not show twice for the same version in one session', async () => {
		const {prompt, updater} = await loadWithUpdate();
		prompt.later();
		expect(prompt.visible).toBe(false);
		updater.desktopUpdateAvailable = false;
		updater.desktopUpdateAvailable = true;
		prompt.refreshClock();
		expect(prompt.visible).toBe(false);
	});

	it('snoozes for 24 hours, then shows again by itself', async () => {
		const {prompt} = await loadWithUpdate();
		prompt.later();
		vi.advanceTimersByTime(DAY_MS - HOUR_MS);
		expect(prompt.visible).toBe(false);
		vi.advanceTimersByTime(HOUR_MS + 2000);
		expect(prompt.visible).toBe(true);
	});

	it('shows again for a newer version while the old one is snoozed', async () => {
		const {prompt, updater} = await loadWithUpdate('1.4.0');
		prompt.later();
		expect(prompt.visible).toBe(false);
		updater.displayVersion = '1.5.0';
		expect(prompt.visible).toBe(true);
	});

	it('does not repeat a snooze made before the version arrived', async () => {
		const {prompt, updater} = await loadWithUpdate(null);
		prompt.later();
		updater.displayVersion = '1.4.0';
		expect(prompt.visible).toBe(false);
	});

	it('keeps the snooze across a restart, and shows again after it ends', async () => {
		const first = await loadWithUpdate();
		first.prompt.later();
		expect(JSON.parse(shared.storage.get('tetatet:desktop-update-prompt:v1') ?? 'null')).toEqual({
			version: '1.4.0',
			at: Date.now(),
		});

		vi.setSystemTime(Date.now() + 2 * HOUR_MS);
		const sameDay = await loadWithUpdate();
		expect(sameDay.prompt.visible).toBe(false);

		vi.setSystemTime(Date.now() + DAY_MS);
		const nextDay = await loadWithUpdate();
		expect(nextDay.prompt.visible).toBe(true);
	});

	it('shows again at the next launch when the card was never answered', async () => {
		const first = await loadWithUpdate();
		expect(first.prompt.visible).toBe(true);
		const relaunched = await loadWithUpdate();
		expect(relaunched.prompt.visible).toBe(true);
	});

	it('survives storage that throws, and still snoozes for the session', async () => {
		shared.storageBroken = true;
		const {prompt} = await loadWithUpdate();
		expect(prompt.visible).toBe(true);
		expect(() => prompt.later()).not.toThrow();
		expect(prompt.visible).toBe(false);
	});

	it('ignores a corrupt saved record', async () => {
		shared.storage.set('tetatet:desktop-update-prompt:v1', '{broken');
		const {prompt} = await loadWithUpdate();
		expect(prompt.visible).toBe(true);
	});

	it('"Update now" starts the update through Updater.applyUpdate, once at a time', async () => {
		const {prompt} = await loadWithUpdate();
		let finish: () => void = () => {};
		shared.applyUpdate.mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const first = prompt.updateNow();
		void prompt.updateNow();
		expect(shared.applyUpdate).toHaveBeenCalledTimes(1);
		expect(prompt.starting).toBe(true);
		finish();
		await first;
		expect(prompt.starting).toBe(false);
	});

	it('"Update now" stays usable when the start call rejects', async () => {
		const {prompt} = await loadWithUpdate();
		shared.applyUpdate.mockRejectedValue(new Error('no'));
		await prompt.updateNow();
		expect(prompt.starting).toBe(false);
		expect(prompt.visible).toBe(true);
	});

	it('"What\'s new" opens the changelog and leaves the card up', async () => {
		const {prompt} = await loadWithUpdate();
		prompt.openChangelog();
		expect(shared.openExternalUrl).toHaveBeenCalledWith('https://tetatet.app.br/changelog');
		expect(prompt.visible).toBe(true);
	});
});
