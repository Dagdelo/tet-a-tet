// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	fetchSoundboardPicker: vi.fn(),
	prefetch: vi.fn(),
}));

vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({
	fetchSoundboardPicker: mocks.fetchSoundboardPicker,
	toSoundboardError: (error: {code?: string | null}) => ({code: error?.code ?? null, status: null}),
}));
vi.mock('@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine', () => ({
	default: {prefetch: mocks.prefetch},
}));

import {loadSoundboardPickerPolicy} from '@app/features/tetatet/soundboard/picker/SoundboardPickerLoad';
import {
	type ChannelPickerResponse,
	pickerResponseFor,
} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSections';
import SoundboardPickerState from '@app/features/tetatet/soundboard/state/SoundboardPickerState';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return {promise, resolve, reject};
}

const picker = (personalAllowed: boolean) => ({personal_allowed: personalAllowed, personal: []});

describe('loadSoundboardPickerPolicy', () => {
	beforeEach(() => {
		mocks.fetchSoundboardPicker.mockReset();
		mocks.prefetch.mockReset();
		SoundboardPickerState.begin();
	});

	it('resets policy state when the channel changes and applies the new answer', async () => {
		mocks.fetchSoundboardPicker.mockResolvedValueOnce(picker(false));
		await loadSoundboardPickerPolicy('300');
		expect(SoundboardPickerState.personalAllowed).toBe(false);

		const second = deferred<ReturnType<typeof picker>>();
		mocks.fetchSoundboardPicker.mockReturnValueOnce(second.promise);
		const pending = loadSoundboardPickerPolicy('301');
		expect(SoundboardPickerState.personalAllowed).toBe(true);
		second.resolve(picker(true));
		await pending;
		expect(mocks.fetchSoundboardPicker).toHaveBeenLastCalledWith('301');
		expect(SoundboardPickerState.personalAllowed).toBe(true);
	});

	it('ignores an older response that completes after a newer one', async () => {
		const first = deferred<ReturnType<typeof picker>>();
		const second = deferred<ReturnType<typeof picker>>();
		mocks.fetchSoundboardPicker.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		const a = loadSoundboardPickerPolicy('300');
		const b = loadSoundboardPickerPolicy('301');
		second.resolve(picker(true));
		expect(await b).toMatchObject({stale: false, failed: false});
		first.resolve(picker(false));
		expect((await a).stale).toBe(true);
		expect(SoundboardPickerState.personalAllowed).toBe(true);
	});

	it('ignores a stale permission failure', async () => {
		const first = deferred<ReturnType<typeof picker>>();
		mocks.fetchSoundboardPicker.mockReturnValueOnce(first.promise).mockResolvedValueOnce(picker(true));
		const a = loadSoundboardPickerPolicy('300');
		await loadSoundboardPickerPolicy('301');
		first.reject({code: 'SOUNDBOARD_MISSING_PERMISSION'});
		expect((await a).stale).toBe(true);
		expect(SoundboardPickerState.missingPermission).toBe(false);
	});

	it('ignores a response that arrives after unmount', async () => {
		const first = deferred<ReturnType<typeof picker>>();
		mocks.fetchSoundboardPicker.mockReturnValueOnce(first.promise);
		const a = loadSoundboardPickerPolicy('300');
		SoundboardPickerState.invalidate();
		first.resolve(picker(false));
		expect((await a).stale).toBe(true);
		expect(SoundboardPickerState.personalAllowed).toBe(true);
		expect(mocks.prefetch).not.toHaveBeenCalled();
	});

	it('records a current missing-permission failure', async () => {
		mocks.fetchSoundboardPicker.mockRejectedValueOnce({code: 'SOUNDBOARD_MISSING_PERMISSION'});
		const result = await loadSoundboardPickerPolicy('300');
		expect(result.failed).toBe(true);
		expect(SoundboardPickerState.missingPermission).toBe(true);
	});

	it('never exposes guild A community sounds while guild B is loading', async () => {
		const withCommunity = (id: string) =>
			({
				server_time: 0,
				scope: id,
				pin_slots: [],
				pin_version: 0,
				pinned: [],
				community: [{id, name: id, hash: 'a'.repeat(64), url: `https://cdn/${id}`, url_expires_at: 1e15}],
				favorites: [],
				recent: [],
				play_counts: [],
				trending: [],
				defaults: [],
				personal_allowed: true,
				personal: [],
			}) as never;
		mocks.fetchSoundboardPicker.mockResolvedValueOnce(withCommunity('a1'));
		const a = await loadSoundboardPickerPolicy('300', {isGuild: true});
		let stored: ChannelPickerResponse | null = {channelId: '300', response: a.picker!};
		expect(pickerResponseFor(stored, '300')?.community?.[0]?.id).toBe('a1');

		const b = deferred<never>();
		mocks.fetchSoundboardPicker.mockReturnValueOnce(b.promise);
		const pending = loadSoundboardPickerPolicy('301', {isGuild: true});
		expect(pickerResponseFor(stored, '301')).toBeNull();
		b.resolve(withCommunity('b1'));
		const result = await pending;
		stored = {channelId: '301', response: result.picker!};
		expect(pickerResponseFor(stored, '301')?.community?.[0]?.id).toBe('b1');
		expect(pickerResponseFor(stored, '300')).toBeNull();
	});
});
