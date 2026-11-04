// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const http = vi.hoisted(() => ({get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn()}));

vi.mock('@app/features/platform/transport/RestTransport', () => ({http}));
vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		warn = vi.fn();
		debug = vi.fn();
	},
}));

import {
	deleteSoundboardSound,
	fetchSoundboardMe,
	fetchSoundboardPicker,
	postSoundboardPlay,
	toSoundboardError,
	updateSoundboardSound,
	uploadSoundboardSound,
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
			body: {server_time: Date.now(), pinned: [], trending: [], defaults: [], favorites: [], personal: []},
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
