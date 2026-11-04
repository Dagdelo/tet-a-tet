// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const fetchGuildSounds = vi.hoisted(() => vi.fn());

vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {applyMe: vi.fn(), setRefetch: vi.fn(), volume: 100},
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({fetchGuildSounds}));
vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		info = vi.fn();
		warn = vi.fn();
		debug = vi.fn();
	},
}));

import SoundboardGuildSounds from '@app/features/tetatet/soundboard/state/SoundboardGuildSounds';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';

function entry(id: string, extra: Partial<SoundboardSoundEntry> = {}): SoundboardSoundEntry {
	return {
		id,
		name: `s${id}`,
		emoji: null,
		is_default: false,
		url: `https://cdn.test/${id}`,
		url_expires_at: Date.now() + 600_000,
		...extra,
	} as SoundboardSoundEntry;
}

describe('SoundboardGuildSounds', () => {
	beforeEach(() => {
		SoundboardGuildSounds.reset();
		SoundboardServerClock.reset();
		fetchGuildSounds.mockReset();
	});

	it('load fills one guild and leaves another empty', async () => {
		fetchGuildSounds.mockResolvedValue({server_time: Date.now(), sounds: [entry('1')]});
		await SoundboardGuildSounds.load('10');
		expect(SoundboardGuildSounds.get('10').sounds.map((s) => s.id)).toEqual(['1']);
		expect(SoundboardGuildSounds.get('10').loaded).toBe(true);
		expect(SoundboardGuildSounds.get('11')).toMatchObject({sounds: [], loaded: false, loading: false, error: null});
	});

	it('two concurrent loads make one request', async () => {
		fetchGuildSounds.mockResolvedValue({server_time: Date.now(), sounds: []});
		await Promise.all([SoundboardGuildSounds.load('10'), SoundboardGuildSounds.load('10')]);
		expect(fetchGuildSounds).toHaveBeenCalledTimes(1);
		await SoundboardGuildSounds.load('10');
		expect(fetchGuildSounds).toHaveBeenCalledTimes(1);
		await SoundboardGuildSounds.load('10', {force: true});
		expect(fetchGuildSounds).toHaveBeenCalledTimes(2);
	});

	it('upsert replaces by id', () => {
		SoundboardGuildSounds.upsert('10', entry('1'));
		SoundboardGuildSounds.upsert('10', entry('2'));
		SoundboardGuildSounds.upsert('10', entry('1', {name: 'renamed'}));
		const sounds = SoundboardGuildSounds.get('10').sounds;
		expect(sounds).toHaveLength(2);
		expect(sounds.find((s) => s.id === '1')?.name).toBe('renamed');
	});

	it('remove drops the sound', () => {
		SoundboardGuildSounds.upsert('10', entry('1'));
		SoundboardGuildSounds.upsert('10', entry('2'));
		SoundboardGuildSounds.remove('10', '1');
		SoundboardGuildSounds.remove('99', '1');
		expect(SoundboardGuildSounds.get('10').sounds.map((s) => s.id)).toEqual(['2']);
	});

	it('defaultsCount counts flagged sounds of that guild', () => {
		SoundboardGuildSounds.upsert('10', entry('1', {is_default: true}));
		SoundboardGuildSounds.upsert('10', entry('2'));
		SoundboardGuildSounds.upsert('10', entry('3', {is_default: true}));
		SoundboardGuildSounds.upsert('11', entry('4', {is_default: true}));
		expect(SoundboardGuildSounds.defaultsCount('10')).toBe(2);
		expect(SoundboardGuildSounds.defaultsCount('12')).toBe(0);
	});

	it('urlFor returns a fresh url without a request and reloads within 30 s of expiry', async () => {
		SoundboardGuildSounds.upsert('10', entry('1'));
		await expect(SoundboardGuildSounds.urlFor('10', '1')).resolves.toBe('https://cdn.test/1');
		expect(fetchGuildSounds).not.toHaveBeenCalled();

		SoundboardGuildSounds.upsert('10', entry('1', {url_expires_at: Date.now() + 10_000}));
		fetchGuildSounds.mockResolvedValue({
			server_time: Date.now(),
			sounds: [entry('1', {url: 'https://cdn.test/1-new'})],
		});
		await expect(SoundboardGuildSounds.urlFor('10', '1')).resolves.toBe('https://cdn.test/1-new');
		expect(fetchGuildSounds).toHaveBeenCalledTimes(1);
	});

	it('a load in flight across reset does not repopulate or clear a newer promise', async () => {
		let resolveOld!: (value: unknown) => void;
		fetchGuildSounds.mockReturnValueOnce(new Promise((resolve) => (resolveOld = resolve)));
		const oldLoad = SoundboardGuildSounds.load('10');
		SoundboardGuildSounds.reset();

		let resolveNew!: (value: unknown) => void;
		fetchGuildSounds.mockReturnValueOnce(new Promise((resolve) => (resolveNew = resolve)));
		const newLoad = SoundboardGuildSounds.load('10');
		expect(fetchGuildSounds).toHaveBeenCalledTimes(2);

		resolveOld({server_time: Date.now(), sounds: [entry('old')]});
		await oldLoad;
		expect(SoundboardGuildSounds.get('10').sounds).toEqual([]);
		expect(SoundboardGuildSounds.get('10').loading).toBe(true);
		const joined = SoundboardGuildSounds.load('10');
		expect(fetchGuildSounds).toHaveBeenCalledTimes(2);

		resolveNew({server_time: Date.now(), sounds: [entry('new')]});
		await Promise.all([newLoad, joined]);
		expect(SoundboardGuildSounds.get('10').sounds.map((s) => s.id)).toEqual(['new']);
		expect(SoundboardGuildSounds.get('10').loading).toBe(false);
	});

	it('a failed load sets error and keeps previous sounds', async () => {
		SoundboardGuildSounds.upsert('10', entry('1'));
		fetchGuildSounds.mockRejectedValue({status: 500});
		await SoundboardGuildSounds.load('10', {force: true});
		const state = SoundboardGuildSounds.get('10');
		expect(state.error).toBe('load_failed');
		expect(state.loading).toBe(false);
		expect(state.sounds.map((s) => s.id)).toEqual(['1']);
	});
});
