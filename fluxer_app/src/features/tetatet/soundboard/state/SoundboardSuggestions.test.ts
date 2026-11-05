// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {SoundboardSuggestionEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const api = vi.hoisted(() => ({
	fetchGuildSounds: vi.fn(),
	fetchGuildSuggestions: vi.fn(),
	fetchMyGuildSuggestions: vi.fn(),
	approveGuildSuggestion: vi.fn(),
	rejectGuildSuggestion: vi.fn(),
	withdrawGuildSuggestion: vi.fn(),
}));
const cacheUsers = vi.hoisted(() => vi.fn());

vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: {message: string}) => ({id: descriptor.message, message: descriptor.message}),
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => api);
vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {applyMe: vi.fn(), setRefetch: vi.fn(), volume: 100},
}));
vi.mock('@app/features/user/state/Users', () => ({default: {cacheUsers}}));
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
import SoundboardSuggestions from '@app/features/tetatet/soundboard/state/SoundboardSuggestions';

function sound(id: string, extra: Partial<SoundboardSoundEntry> = {}): SoundboardSoundEntry {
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

function suggestion(
	id: string,
	status: SoundboardSuggestionEntry['status'] = 'pending',
	extra: Partial<SoundboardSoundEntry> = {},
): SoundboardSuggestionEntry {
	return {
		sound: sound(id, extra),
		status,
		suggested_at: '2026-01-01T00:00:00.000Z',
		reviewed_by: null,
		reviewed_at: null,
		reason: null,
	};
}

const ids = (entries: Array<SoundboardSuggestionEntry>) => entries.map((entry) => entry.sound.id);

describe('SoundboardSuggestions', () => {
	beforeEach(() => {
		SoundboardSuggestions.reset();
		SoundboardGuildSounds.reset();
		SoundboardServerClock.reset();
		for (const fn of [...Object.values(api), cacheUsers]) fn.mockReset();
	});

	it('loadPending caches the response users before storing and leaves other guilds empty', async () => {
		const users = [{id: 'u1', username: 'p'}];
		cacheUsers.mockImplementation(() => {
			expect(SoundboardSuggestions.get('10', 'pending').loaded).toBe(false);
		});
		api.fetchGuildSuggestions.mockResolvedValue({server_time: Date.now(), suggestions: [suggestion('1')], users});
		await SoundboardSuggestions.loadPending('10');
		expect(cacheUsers).toHaveBeenCalledWith(users);
		expect(ids(SoundboardSuggestions.get('10', 'pending').entries)).toEqual(['1']);
		expect(SoundboardSuggestions.get('10', 'pending').loaded).toBe(true);
		expect(SoundboardSuggestions.pendingCount('10')).toBe(1);
		expect(SoundboardSuggestions.get('11', 'pending')).toMatchObject({entries: [], loaded: false, error: null});
		expect(SoundboardSuggestions.get('10', 'mine').loaded).toBe(false);
	});

	it('loadMine fills the mine list only', async () => {
		api.fetchMyGuildSuggestions.mockResolvedValue({
			server_time: Date.now(),
			suggestions: [suggestion('2', 'rejected')],
			users: [],
		});
		await SoundboardSuggestions.loadMine('10');
		expect(ids(SoundboardSuggestions.get('10', 'mine').entries)).toEqual(['2']);
		expect(api.fetchGuildSuggestions).not.toHaveBeenCalled();
		expect(SoundboardSuggestions.pendingCount('10')).toBe(0);
	});

	it('concurrent loads make one request and force reloads', async () => {
		api.fetchGuildSuggestions.mockResolvedValue({server_time: Date.now(), suggestions: [], users: []});
		await Promise.all([SoundboardSuggestions.loadPending('10'), SoundboardSuggestions.loadPending('10')]);
		await SoundboardSuggestions.loadPending('10');
		expect(api.fetchGuildSuggestions).toHaveBeenCalledTimes(1);
		await SoundboardSuggestions.loadPending('10', {force: true});
		expect(api.fetchGuildSuggestions).toHaveBeenCalledTimes(2);
	});

	it('approve removes the entry from pending and upserts the sound into the guild store', async () => {
		api.fetchGuildSuggestions.mockResolvedValue({
			server_time: Date.now(),
			suggestions: [suggestion('1'), suggestion('2')],
			users: [],
		});
		await SoundboardSuggestions.loadPending('10');
		const live = sound('1', {name: 'renamed'});
		api.approveGuildSuggestion.mockResolvedValue(live);
		await expect(SoundboardSuggestions.approve('10', '1', {name: 'renamed'})).resolves.toBe(live);
		expect(api.approveGuildSuggestion).toHaveBeenCalledWith('10', '1', {name: 'renamed'});
		expect(ids(SoundboardSuggestions.get('10', 'pending').entries)).toEqual(['2']);
		expect(SoundboardGuildSounds.get('10').sounds).toEqual([live]);
	});

	it('a failed approve keeps the entry and does not touch the guild store', async () => {
		api.fetchGuildSuggestions.mockResolvedValue({server_time: Date.now(), suggestions: [suggestion('1')], users: []});
		await SoundboardSuggestions.loadPending('10');
		api.approveGuildSuggestion.mockRejectedValue({status: 400, body: {code: 'MAX_SOUNDBOARD_SOUNDS'}});
		await expect(SoundboardSuggestions.approve('10', '1')).rejects.toMatchObject({status: 400});
		expect(ids(SoundboardSuggestions.get('10', 'pending').entries)).toEqual(['1']);
		expect(SoundboardGuildSounds.get('10').sounds).toEqual([]);
	});

	it('reject removes the entry from pending', async () => {
		api.fetchGuildSuggestions.mockResolvedValue({
			server_time: Date.now(),
			suggestions: [suggestion('1'), suggestion('2')],
			users: [],
		});
		await SoundboardSuggestions.loadPending('10');
		api.rejectGuildSuggestion.mockResolvedValue(undefined);
		await SoundboardSuggestions.reject('10', '1', {reason: 'too loud'});
		expect(api.rejectGuildSuggestion).toHaveBeenCalledWith('10', '1', {reason: 'too loud'});
		expect(ids(SoundboardSuggestions.get('10', 'pending').entries)).toEqual(['2']);
	});

	it('withdraw keeps the entry in mine as withdrawn', async () => {
		api.fetchMyGuildSuggestions.mockResolvedValue({
			server_time: Date.now(),
			suggestions: [suggestion('1'), suggestion('2', 'approved')],
			users: [],
		});
		await SoundboardSuggestions.loadMine('10');
		const withdrawn = suggestion('1', 'withdrawn', {url: undefined, url_expires_at: undefined});
		api.withdrawGuildSuggestion.mockResolvedValue(withdrawn);
		await expect(SoundboardSuggestions.withdraw('10', '1')).resolves.toBe(withdrawn);
		const mine = SoundboardSuggestions.get('10', 'mine').entries;
		expect(mine).toHaveLength(2);
		expect(mine.find((entry) => entry.sound.id === '1')?.status).toBe('withdrawn');
	});

	it('addMine puts a new entry first and replaces an existing one', () => {
		SoundboardSuggestions.addMine('10', suggestion('1'));
		SoundboardSuggestions.addMine('10', suggestion('2'));
		SoundboardSuggestions.addMine('10', suggestion('1', 'approved'));
		const mine = SoundboardSuggestions.get('10', 'mine').entries;
		expect(ids(mine)).toEqual(['2', '1']);
		expect(mine[1]?.status).toBe('approved');
	});

	it('urlFor returns a fresh url without a request and reloads within 30 s of expiry', async () => {
		SoundboardSuggestions.addMine('10', suggestion('1'));
		await expect(SoundboardSuggestions.urlFor('10', '1', 'mine')).resolves.toBe('https://cdn.test/1');
		expect(api.fetchMyGuildSuggestions).not.toHaveBeenCalled();

		SoundboardSuggestions.addMine('10', suggestion('1', 'pending', {url_expires_at: Date.now() + 10_000}));
		api.fetchMyGuildSuggestions.mockResolvedValue({
			server_time: Date.now(),
			suggestions: [suggestion('1', 'pending', {url: 'https://cdn.test/1-new'})],
			users: [],
		});
		await expect(SoundboardSuggestions.urlFor('10', '1', 'mine')).resolves.toBe('https://cdn.test/1-new');
		expect(api.fetchMyGuildSuggestions).toHaveBeenCalledTimes(1);
	});

	it('urlFor is null for an entry without a url', async () => {
		SoundboardSuggestions.addMine('10', suggestion('1', 'rejected', {url: undefined, url_expires_at: undefined}));
		api.fetchMyGuildSuggestions.mockResolvedValue({
			server_time: Date.now(),
			suggestions: [suggestion('1', 'rejected', {url: undefined, url_expires_at: undefined})],
			users: [],
		});
		await expect(SoundboardSuggestions.urlFor('10', '1', 'mine')).resolves.toBeNull();
	});

	it('a failed load sets error and keeps previous entries', async () => {
		SoundboardSuggestions.addMine('10', suggestion('1'));
		api.fetchMyGuildSuggestions.mockRejectedValue({status: 500});
		await SoundboardSuggestions.loadMine('10', {force: true});
		const state = SoundboardSuggestions.get('10', 'mine');
		expect(state.error).toBe('load_failed');
		expect(state.loading).toBe(false);
		expect(ids(state.entries)).toEqual(['1']);
	});

	it('reset clears the lists and ignores a load that was in flight', async () => {
		let resolveOld!: (value: unknown) => void;
		api.fetchGuildSuggestions.mockReturnValueOnce(new Promise((resolve) => (resolveOld = resolve)));
		const oldLoad = SoundboardSuggestions.loadPending('10');
		SoundboardSuggestions.reset();
		resolveOld({server_time: Date.now(), suggestions: [suggestion('old')], users: []});
		await oldLoad;
		expect(SoundboardSuggestions.get('10', 'pending').entries).toEqual([]);
		expect(cacheUsers).not.toHaveBeenCalled();

		SoundboardSuggestions.addMine('10', suggestion('1'));
		SoundboardSuggestions.reset();
		expect(SoundboardSuggestions.get('10', 'mine').entries).toEqual([]);
	});
});
