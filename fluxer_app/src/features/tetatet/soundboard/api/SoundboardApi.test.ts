// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const http = vi.hoisted(() => ({get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn()}));

vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {applyMe: vi.fn(), setRefetch: vi.fn(), volume: 100},
}));
vi.mock('@app/features/platform/transport/RestTransport', () => ({http}));
vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		warn = vi.fn();
		debug = vi.fn();
	},
}));

import {
	addSoundboardFavorite,
	approveGuildSuggestion,
	blockGuildSound,
	deleteGuildSound,
	deleteSoundboardSound,
	fetchGuildPolicy,
	fetchGuildSoundBlocks,
	fetchGuildSounds,
	fetchGuildSuggestions,
	fetchMyGuildSuggestions,
	fetchSoundboardMe,
	fetchSoundboardPicker,
	fetchSoundboardReportTarget,
	postSoundboardPlay,
	rejectGuildSuggestion,
	removeSoundboardFavorite,
	reportSoundboardSound,
	setSoundboardPins,
	suggestGuildSound,
	toSoundboardError,
	unblockGuildSound,
	updateGuildPolicy,
	updateGuildSound,
	updateSoundboardSettings,
	updateSoundboardSound,
	uploadGuildSound,
	uploadSoundboardSound,
	withdrawGuildSuggestion,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';

describe('SoundboardApi', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		SoundboardServerClock.reset();
	});

	it('GET @me hands server_time to the clock', async () => {
		http.get.mockResolvedValue({
			body: {server_time: Date.now() + 5000, sounds: [], favorites: [], pins: [], volume: 100},
		});
		const body = await fetchSoundboardMe();
		expect(http.get).toHaveBeenCalledWith('/tetatet/soundboard/@me');
		expect(body.volume).toBe(100);
		expect(SoundboardServerClock.hasSample()).toBe(true);
		expect(SoundboardServerClock.serverNow() - Date.now()).toBeGreaterThan(4000);
	});

	it('POST upload sends the body', async () => {
		http.post.mockResolvedValue({body: {id: '1'}});
		const req = {name: 'Hi', emoji: null, audio: 'AAAA'};
		await expect(uploadSoundboardSound(req)).resolves.toEqual({id: '1'});
		expect(http.post).toHaveBeenCalledWith('/tetatet/soundboard/@me/sounds', {body: req});
	});

	it('PATCH update sends the body', async () => {
		http.patch.mockResolvedValue({body: {id: '7'}});
		await updateSoundboardSound('7', {name: 'New'});
		expect(http.patch).toHaveBeenCalledWith('/tetatet/soundboard/@me/sounds/7', {body: {name: 'New'}});
	});

	it('DELETE sends no body', async () => {
		http.delete.mockResolvedValue({body: undefined});
		await deleteSoundboardSound('7');
		expect(http.delete).toHaveBeenCalledWith('/tetatet/soundboard/@me/sounds/7');
	});

	it('GET picker uses the channel path and feeds the clock', async () => {
		http.get.mockResolvedValue({
			body: {
				server_time: Date.now(),
				scope: '42',
				pin_slots: [],
				pin_version: 0,
				pinned: [],
				community: [],
				favorites: [],
				personal: [],
				recent: [],
				play_counts: [],
				trending: [],
				defaults: [],
			},
		});
		await fetchSoundboardPicker('42');
		expect(http.get).toHaveBeenCalledWith('/tetatet/soundboard/channels/42/picker');
		expect(SoundboardServerClock.hasSample()).toBe(true);
	});

	it('POST play sends string ids and feeds the clock', async () => {
		http.post.mockResolvedValue({body: {server_time: Date.now(), play_id: 'p'}});
		const req = {sound_id: '9', connection_id: 'c', play_id: 'a'.repeat(16)};
		await postSoundboardPlay('42', req);
		expect(http.post).toHaveBeenCalledWith('/tetatet/soundboard/channels/42/plays', {body: req});
		expect(SoundboardServerClock.hasSample()).toBe(true);
	});

	it('GET guild sounds hands server_time to the clock', async () => {
		http.get.mockResolvedValue({body: {server_time: Date.now() + 5000, sounds: []}});
		const body = await fetchGuildSounds('5');
		expect(http.get).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/sounds');
		expect(body.sounds).toEqual([]);
		expect(SoundboardServerClock.hasSample()).toBe(true);
		expect(SoundboardServerClock.serverNow() - Date.now()).toBeGreaterThan(4000);
	});

	it('POST guild upload sends the body', async () => {
		http.post.mockResolvedValue({body: {id: '1'}});
		const req = {name: 'Hi', emoji: null, audio: 'AAAA'};
		await expect(uploadGuildSound('5', req)).resolves.toEqual({id: '1'});
		expect(http.post).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/sounds', {body: req});
	});

	it('PATCH guild sound sends the body', async () => {
		http.patch.mockResolvedValue({body: {id: '7'}});
		await updateGuildSound('5', '7', {is_default: true});
		expect(http.patch).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/sounds/7', {body: {is_default: true}});
	});

	it('DELETE guild sound sends no body', async () => {
		http.delete.mockResolvedValue({body: undefined});
		await deleteGuildSound('5', '7');
		expect(http.delete).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/sounds/7');
	});

	it('GET guild policy returns the body', async () => {
		const policy = {cooldown_s: 3, channel_limit_per_min: 10, allow_personal: true, allow_external: false};
		http.get.mockResolvedValue({body: policy});
		await expect(fetchGuildPolicy('5')).resolves.toEqual(policy);
		expect(http.get).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/policy');
	});

	it('PATCH guild policy sends only the given fields', async () => {
		http.patch.mockResolvedValue({body: {cooldown_s: 0}});
		await updateGuildPolicy('5', {cooldown_s: 0});
		expect(http.patch).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/policy', {body: {cooldown_s: 0}});
	});

	it('toSoundboardError reads code, status and retry_after', () => {
		expect(toSoundboardError({status: 429, body: {code: 'RATE_LIMITED', retry_after: 3}})).toEqual({
			code: 'RATE_LIMITED',
			status: 429,
			retryAfter: 3,
		});
		expect(toSoundboardError({status: 503, body: 'x'})).toEqual({code: null, status: 503});
		expect(toSoundboardError(null)).toEqual({code: null, status: null});
	});
});

describe('SoundboardApi suggestions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		SoundboardServerClock.reset();
	});

	it('POST suggest sends channel_id with the sound body', async () => {
		http.post.mockResolvedValue({body: {status: 'pending'}});
		const req = {name: 'Hi', audio: 'AAAA', channel_id: '300'};
		await expect(suggestGuildSound('5', req)).resolves.toEqual({status: 'pending'});
		expect(http.post).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/suggestions', {body: req});
	});

	it('GET both lists use their paths and feed the clock', async () => {
		http.get.mockResolvedValue({body: {server_time: Date.now() + 5000, suggestions: [], users: []}});
		await fetchGuildSuggestions('5');
		expect(http.get).toHaveBeenLastCalledWith('/tetatet/soundboard/guilds/5/suggestions');
		await fetchMyGuildSuggestions('5');
		expect(http.get).toHaveBeenLastCalledWith('/tetatet/soundboard/guilds/5/suggestions/@me');
		expect(SoundboardServerClock.hasSample()).toBe(true);
	});

	it('POST approve sends the overrides and returns the sound', async () => {
		http.post.mockResolvedValue({body: {id: '7'}});
		await expect(approveGuildSuggestion('5', '7', {name: 'New', is_default: true})).resolves.toEqual({id: '7'});
		expect(http.post).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/suggestions/7/approve', {
			body: {name: 'New', is_default: true},
		});
		await approveGuildSuggestion('5', '7');
		expect(http.post).toHaveBeenLastCalledWith('/tetatet/soundboard/guilds/5/suggestions/7/approve', {body: {}});
	});

	it('POST reject sends the reason', async () => {
		http.post.mockResolvedValue({body: undefined});
		await rejectGuildSuggestion('5', '7', {reason: 'no'});
		expect(http.post).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/suggestions/7/reject', {body: {reason: 'no'}});
	});

	it('DELETE withdraw returns the withdrawn entry', async () => {
		http.delete.mockResolvedValue({body: {status: 'withdrawn'}});
		await expect(withdrawGuildSuggestion('5', '7')).resolves.toEqual({status: 'withdrawn'});
		expect(http.delete).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/suggestions/7');
	});

	it('toSoundboardError reads the quota scope', () => {
		expect(
			toSoundboardError({status: 400, body: {code: 'MAX_SOUNDBOARD_SUGGESTIONS', scope: 'member', max: 3}}),
		).toEqual({
			code: 'MAX_SOUNDBOARD_SUGGESTIONS',
			status: 400,
			scope: 'member',
		});
	});
});

describe('SoundboardApi user state and blocks', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		SoundboardServerClock.reset();
	});

	it('PUT favorite uses the sound path and returns the state', async () => {
		http.put.mockResolvedValue({body: {revision: 2}});
		await expect(addSoundboardFavorite('9')).resolves.toEqual({revision: 2});
		expect(http.put).toHaveBeenCalledWith('/tetatet/soundboard/@me/favorites/9');
	});

	it('DELETE favorite uses the sound path and returns the state', async () => {
		http.delete.mockResolvedValue({body: {revision: 3}});
		await expect(removeSoundboardFavorite('9')).resolves.toEqual({revision: 3});
		expect(http.delete).toHaveBeenCalledWith('/tetatet/soundboard/@me/favorites/9');
	});

	it('PUT pins sends the scope and the slots', async () => {
		http.put.mockResolvedValue({body: {revision: 4, scope: '5', slots: [], pin_version: 7}});
		const slots = [{kind: 'favorite', id: '9'}, null] as never;
		await expect(setSoundboardPins('5', slots)).resolves.toMatchObject({scope: '5', pin_version: 7});
		expect(http.put).toHaveBeenCalledWith('/tetatet/soundboard/@me/pins', {body: {scope: '5', slots}});
		await setSoundboardPins('dm', slots);
		expect(http.put).toHaveBeenLastCalledWith('/tetatet/soundboard/@me/pins', {body: {scope: 'dm', slots}});
	});

	it('PATCH settings sends the volume', async () => {
		http.patch.mockResolvedValue({body: {volume: 150}});
		await expect(updateSoundboardSettings({volume: 150})).resolves.toEqual({volume: 150});
		expect(http.patch).toHaveBeenCalledWith('/tetatet/soundboard/@me/settings', {body: {volume: 150}});
	});

	it('GET blocks hands server_time to the clock', async () => {
		http.get.mockResolvedValue({body: {server_time: Date.now() + 5000, blocked: [], recent_external: []}});
		await fetchGuildSoundBlocks('5');
		expect(http.get).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/blocks');
		expect(SoundboardServerClock.hasSample()).toBe(true);
	});

	it('GET report-target sends channel_id only when given', async () => {
		http.get.mockResolvedValue({body: {sound: {id: '7'}}});
		await fetchSoundboardReportTarget('7');
		expect(http.get).toHaveBeenLastCalledWith('/tetatet/soundboard/sounds/7/report-target', undefined);
		await expect(fetchSoundboardReportTarget('7', '300')).resolves.toEqual({sound: {id: '7'}});
		expect(http.get).toHaveBeenLastCalledWith('/tetatet/soundboard/sounds/7/report-target', {
			query: {channel_id: '300'},
		});
	});

	it('POST report sends the body to the sound report route', async () => {
		http.post.mockResolvedValue({body: {report_id: '1', status: 'pending', reported_at: 'now'}});
		const body = {revision_hash: 'h', locale: 'en', steps: [], channel_id: '300'} as never;
		await expect(reportSoundboardSound('7', body)).resolves.toMatchObject({report_id: '1'});
		expect(http.post).toHaveBeenCalledWith('/tetatet/soundboard/sounds/7/report', {body});
	});

	it('PUT and DELETE block use the guild and sound path', async () => {
		http.put.mockResolvedValue({body: undefined});
		http.delete.mockResolvedValue({body: undefined});
		await blockGuildSound('5', '7');
		await unblockGuildSound('5', '7');
		expect(http.put).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/blocks/7');
		expect(http.delete).toHaveBeenCalledWith('/tetatet/soundboard/guilds/5/blocks/7');
	});
});
