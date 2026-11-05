// SPDX-License-Identifier: AGPL-3.0-or-later

import {readFileSync} from 'node:fs';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const persistCalls = vi.hoisted(
	() => [] as Array<[unknown, string, Array<string>, {onRehydrated?: (e: null) => void}?]>,
);
vi.mock('@app/features/platform/utils/MobXPersistence', () => ({
	makePersistent: async (...args: (typeof persistCalls)[number]) => {
		persistCalls.push(args);
	},
}));

import {
	createEntranceSoundListenerActions,
	getEntranceSoundListenerView,
} from '@app/features/tetatet/entrance_sound/EntranceSoundListenerControls';
import EntranceSoundMasterVolume from '@app/features/tetatet/entrance_sound/EntranceSoundMasterVolume';
import {getEntranceSoundVolumePercent} from '@app/features/tetatet/entrance_sound/EntranceSoundVolumeResolver';
import EntranceSoundListenerPrefs from '@app/features/voice/state/EntranceSoundListenerPrefs';

const USER = '1001';
const OTHER = '1002';

function resetStores(): void {
	EntranceSoundMasterVolume.reset();
	EntranceSoundListenerPrefs.volumes = {};
	EntranceSoundListenerPrefs.localMutes = {};
	EntranceSoundListenerPrefs.volumesMigratedV1 = true;
}

describe('entrance sound volume for one listener', () => {
	beforeEach(resetStores);

	it('follows the master volume until a person value is set', () => {
		EntranceSoundMasterVolume.setVolume(60);
		expect(getEntranceSoundVolumePercent(USER)).toBe(60);
		expect(getEntranceSoundListenerView(USER)).toMatchObject({volume: 60, usingDefault: true, masterVolume: 60});
		EntranceSoundMasterVolume.setVolume(140);
		expect(getEntranceSoundVolumePercent(USER)).toBe(140);
	});

	it('replaces the master volume with the person value, for that person only', () => {
		EntranceSoundMasterVolume.setVolume(60);
		createEntranceSoundListenerActions(USER).setVolume(150);
		expect(getEntranceSoundVolumePercent(USER)).toBe(150);
		expect(getEntranceSoundVolumePercent(OTHER)).toBe(60);
		EntranceSoundMasterVolume.setVolume(10);
		expect(getEntranceSoundVolumePercent(USER)).toBe(150);
		expect(getEntranceSoundListenerView(USER)).toMatchObject({volume: 150, usingDefault: false});
	});

	it('keeps an override of 100 as an override when the master is lower', () => {
		EntranceSoundMasterVolume.setVolume(40);
		createEntranceSoundListenerActions(USER).setVolume(100);
		expect(getEntranceSoundVolumePercent(USER)).toBe(100);
		expect(getEntranceSoundListenerView(USER).usingDefault).toBe(false);
	});

	it('goes back to the master volume on "Use default" and leaves the mute alone', () => {
		const actions = createEntranceSoundListenerActions(USER);
		EntranceSoundMasterVolume.setVolume(80);
		actions.setVolume(20);
		actions.setMuted(true);
		actions.useDefault();
		expect(EntranceSoundListenerPrefs.getOverride(USER)).toBeNull();
		expect(EntranceSoundListenerPrefs.isMuted(USER)).toBe(true);
		expect(getEntranceSoundVolumePercent(USER)).toBe(0);
		actions.setMuted(false);
		expect(getEntranceSoundVolumePercent(USER)).toBe(80);
		expect(getEntranceSoundListenerView(USER).usingDefault).toBe(true);
	});

	it('does not touch other people when one person is reset', () => {
		createEntranceSoundListenerActions(USER).setVolume(30);
		createEntranceSoundListenerActions(OTHER).setVolume(170);
		createEntranceSoundListenerActions(USER).useDefault();
		expect(EntranceSoundListenerPrefs.getOverride(OTHER)).toBe(170);
	});

	it('lets mute win over the override and the master volume', () => {
		const actions = createEntranceSoundListenerActions(USER);
		EntranceSoundMasterVolume.setVolume(200);
		actions.setVolume(200);
		actions.setMuted(true);
		expect(getEntranceSoundVolumePercent(USER)).toBe(0);
	});
});

describe('migration of stored per-person volumes', () => {
	beforeEach(resetStores);

	it('keeps values other than 100 as overrides and turns 100 into unset, once', () => {
		EntranceSoundListenerPrefs.volumesMigratedV1 = false;
		EntranceSoundListenerPrefs.volumes = {[USER]: 100, [OTHER]: 35};
		EntranceSoundMasterVolume.setVolume(70);
		EntranceSoundListenerPrefs.migrateVolumes();
		expect(EntranceSoundListenerPrefs.volumesMigratedV1).toBe(true);
		expect(EntranceSoundListenerPrefs.getOverride(USER)).toBeNull();
		expect(EntranceSoundListenerPrefs.getOverride(OTHER)).toBe(35);
		expect(getEntranceSoundVolumePercent(USER)).toBe(70);
		expect(getEntranceSoundVolumePercent(OTHER)).toBe(35);
	});

	it('persists the flag with the volumes and migrates again after a storage-scope rehydration', () => {
		const call = persistCalls.find(([, key]) => key === 'EntranceSoundListenerPrefs');
		expect(call?.[2]).toEqual(expect.arrayContaining(['volumes', 'localMutes', 'volumesMigratedV1']));
		EntranceSoundListenerPrefs.volumesMigratedV1 = false;
		EntranceSoundListenerPrefs.volumes = {[USER]: 100, [OTHER]: 30};
		call?.[3]?.onRehydrated?.(null);
		expect(EntranceSoundListenerPrefs.getOverride(USER)).toBeNull();
		expect(EntranceSoundListenerPrefs.getOverride(OTHER)).toBe(30);
	});

	it('does not run again, so a deliberate override of 100 survives the next load', () => {
		EntranceSoundListenerPrefs.volumesMigratedV1 = false;
		EntranceSoundListenerPrefs.volumes = {};
		EntranceSoundListenerPrefs.migrateVolumes();
		createEntranceSoundListenerActions(USER).setVolume(100);
		EntranceSoundListenerPrefs.migrateVolumes();
		expect(EntranceSoundListenerPrefs.getOverride(USER)).toBe(100);
	});
});

describe('wiring', () => {
	const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

	it('the playback engine takes its per-person volume from the resolver', () => {
		const engine = read('../../voice/engine/EntranceSoundPlaybackEngine.ts');
		expect(engine).toContain('getEntranceSoundVolumePercent(userId)');
		expect(engine).not.toContain('EntranceSoundListenerPrefs.getVolume');
	});
});
