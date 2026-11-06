// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	createToast: vi.fn(),
	add: vi.fn(),
	remove: vi.fn(),
	setPins: vi.fn(),
	updateSettings: vi.fn(),
}));

vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: mocks.createToast}));
vi.mock('@app/features/i18n/utils/CommonMessageDescriptors', () => ({
	TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR: {id: 'try', message: 'Try again in a moment.'},
}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_FAVORITES_FULL_ERROR_DESCRIPTOR: {id: 'fav-full', message: 'fav full'},
	SOUNDBOARD_PINS_FULL_ERROR_DESCRIPTOR: {id: 'pins-full', message: 'pins full'},
	SOUNDBOARD_PIN_NOT_ALLOWED_ERROR_DESCRIPTOR: {id: 'pin-bad', message: 'pin bad'},
	SOUNDBOARD_USER_SETTINGS_SAVE_ERROR_DESCRIPTOR: {id: 'save', message: 'save failed'},
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({
	addSoundboardFavorite: mocks.add,
	removeSoundboardFavorite: mocks.remove,
	setSoundboardPins: mocks.setPins,
	updateSoundboardSettings: mocks.updateSettings,
	toSoundboardError: (error: {body?: {code?: string}} | null) => ({code: error?.body?.code ?? null, status: null}),
}));

import SoundboardUserState from '@app/features/tetatet/soundboard/state/SoundboardUserState';
import {i18n} from '@lingui/core';

i18n.loadAndActivate({locale: 'en', messages: {}});

const E = 'epoch-a';
const E2 = 'epoch-b';

function entry(id: string) {
	return {id, name: `s${id}`, emoji: null, duration_ms: 1000, hash: 'h'.repeat(64)} as never;
}

function ref(id: string, kind: 'personal' | 'favorite' = 'favorite') {
	return {kind, id} as never;
}

function state(epoch: string, revision: number, over: Record<string, unknown> = {}) {
	return {epoch, revision, favorites: [], pins: [], volume: 100, ...over} as never;
}

function me(epoch: string | undefined, revision: number | undefined, over: Record<string, unknown> = {}) {
	return {epoch, revision, server_time: 0, sounds: [], favorites: [], pins: [], volume: 100, ...over} as never;
}

const G1 = '1000';
const G2 = '2000';

function pinResponse(scope: string, slots: unknown, pinVersion: number, revision: number, epoch = E) {
	return state(epoch, revision, {scope, slots, pin_version: pinVersion});
}

function echoPins() {
	mocks.setPins.mockImplementation(async (scope: string, slots: unknown) =>
		pinResponse(scope, slots, SoundboardUserState.revision + 1, SoundboardUserState.revision + 1),
	);
}

describe('SoundboardUserState', () => {
	let refetch: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
		for (const fn of Object.values(mocks)) fn.mockReset();
		SoundboardUserState.reset();
		refetch = vi.fn(() => new Promise(() => {}));
		SoundboardUserState.setRefetch(refetch as unknown as () => Promise<unknown>);
	});

	afterEach(() => {
		SoundboardUserState.reset();
		vi.useRealTimers();
	});

	it('orders revisions within one epoch', () => {
		SoundboardUserState.applyState(state(E, 3, {volume: 30}));
		SoundboardUserState.applyState(state(E, 2, {volume: 20}));
		expect(SoundboardUserState.volume).toBe(30);
		SoundboardUserState.applyState(state(E, 4, {volume: 40}));
		expect(SoundboardUserState.volume).toBe(40);
		expect(SoundboardUserState.revision).toBe(4);
	});

	it('handles @me without epoch and revision from an older server', () => {
		SoundboardUserState.applyMe(me(undefined, undefined, {volume: 70}));
		expect(SoundboardUserState.volume).toBe(70);
		expect(SoundboardUserState.epoch).toBeNull();
		expect(SoundboardUserState.revision).toBe(-1);
		SoundboardUserState.applyMe(me(undefined, undefined, {volume: 80}));
		expect(SoundboardUserState.volume).toBe(80);
		SoundboardUserState.applyMe(me(E, 5, {volume: 50}));
		SoundboardUserState.applyMe(me(undefined, undefined, {volume: 10, favorites: [], pins: []}));
		expect(SoundboardUserState.volume).toBe(50);
		expect(SoundboardUserState.epoch).toBe(E);
	});

	it('lets only @me move to another epoch, and refetches once for a mismatched event', () => {
		SoundboardUserState.applyMe(me(E, 5, {volume: 50}));
		SoundboardUserState.applyMe(me('', 0, {volume: 60}));
		expect(SoundboardUserState.epoch).toBe('');
		expect(SoundboardUserState.volume).toBe(60);

		SoundboardUserState.applyState(state(E, 9, {volume: 90}));
		expect(SoundboardUserState.volume).toBe(60);
		expect(refetch).toHaveBeenCalledTimes(1);

		SoundboardUserState.applyState(state(E2, 1, {volume: 11}));
		expect(SoundboardUserState.volume).toBe(60);
		expect(refetch).toHaveBeenCalledTimes(1);

		SoundboardUserState.applyMe(me(E2, 1, {volume: 11}));
		expect(SoundboardUserState.epoch).toBe(E2);
		expect(SoundboardUserState.volume).toBe(11);
	});

	it('starts a new refetch after the previous one settled', async () => {
		let resolve: () => void = () => {};
		refetch.mockImplementationOnce(() => new Promise<void>((r) => (resolve = r)));
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyState(state(E2, 1));
		SoundboardUserState.applyState(state(E2, 2));
		expect(refetch).toHaveBeenCalledTimes(1);
		resolve();
		await Promise.resolve();
		await Promise.resolve();
		SoundboardUserState.applyState(state(E2, 3));
		expect(refetch).toHaveBeenCalledTimes(2);
	});

	it('adopts the epoch of an event on a fresh store', () => {
		SoundboardUserState.applyState(state(E, 2, {volume: 20}));
		expect(SoundboardUserState.epoch).toBe(E);
		expect(SoundboardUserState.volume).toBe(20);
		expect(refetch).not.toHaveBeenCalled();
	});

	it('handles a write response from another epoch like an event', async () => {
		SoundboardUserState.applyMe(me(E, 5));
		mocks.add.mockResolvedValue(state(E2, 1, {favorites: [entry('1')]}));
		await SoundboardUserState.toggleFavorite(entry('1'));
		expect(SoundboardUserState.favorites).toEqual([]);
		expect(refetch).toHaveBeenCalledTimes(1);
	});

	it('toggles a favorite through add then remove', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		mocks.add.mockResolvedValue(state(E, 2, {favorites: [entry('1')]}));
		await SoundboardUserState.toggleFavorite(entry('1'));
		expect(mocks.add).toHaveBeenCalledWith('1');
		expect(SoundboardUserState.isFavorite('1')).toBe(true);
		mocks.remove.mockResolvedValue(state(E, 3));
		await SoundboardUserState.toggleFavorite(entry('1'));
		expect(mocks.remove).toHaveBeenCalledWith('1');
		expect(SoundboardUserState.isFavorite('1')).toBe(false);
	});

	it('maps errors to toasts', async () => {
		mocks.add.mockRejectedValue({body: {code: 'MAX_SOUNDBOARD_FAVORITES'}});
		await SoundboardUserState.toggleFavorite(entry('1'));
		mocks.add.mockRejectedValue({body: {code: 'SOUNDBOARD_STATE_BUSY'}});
		await SoundboardUserState.toggleFavorite(entry('1'));
		mocks.add.mockRejectedValue(new Error('boom'));
		await SoundboardUserState.toggleFavorite(entry('1'));
		const messages = mocks.createToast.mock.calls.map((call) => call[0].children);
		expect(messages).toEqual(['fav full', 'Try again in a moment.', 'save failed']);
	});

	it('pins into the first null slot, appends, and refuses an 11th', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [ref('1'), null, ref('3')], 1);
		echoPins();
		await SoundboardUserState.pin(G1, ref('9'));
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('1'), ref('9'), ref('3')]);
		await SoundboardUserState.pin(G1, ref('10'));
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('1'), ref('9'), ref('3'), ref('10')]);
		for (let i = 20; i < 26; i++) await SoundboardUserState.pin(G1, ref(String(i)));
		expect(SoundboardUserState.pinsFor(G1)).toHaveLength(10);
		mocks.setPins.mockClear();
		await SoundboardUserState.pin(G1, ref('99'));
		expect(mocks.setPins).not.toHaveBeenCalled();
		expect(mocks.createToast.mock.calls.at(-1)?.[0].children).toBe('pins full');
	});

	it('unpins into a null slot and moves pins, doing nothing at the ends', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [ref('1'), ref('2'), ref('3')], 1);
		echoPins();
		await SoundboardUserState.movePin(G1, 0, -1);
		await SoundboardUserState.movePin(G1, 2, 1);
		expect(mocks.setPins).not.toHaveBeenCalled();
		await SoundboardUserState.movePin(G1, 0, 1);
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('2'), ref('1'), ref('3')]);
		await SoundboardUserState.movePin(G1, 2, -1);
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('2'), ref('3'), ref('1')]);
		await SoundboardUserState.unpin(G1, 1);
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('2'), null, ref('1')]);
	});

	it('writes no pins for a scope whose picker response has not been applied', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		echoPins();
		expect(SoundboardUserState.pinsKnown(G1)).toBe(false);
		await SoundboardUserState.pin(G1, ref('9', 'personal'));
		await SoundboardUserState.unpin(G1, 0);
		await SoundboardUserState.movePin(G1, 0, 1);
		expect(mocks.setPins).not.toHaveBeenCalled();
		expect(SoundboardUserState.pinsFor(G1)).toEqual([]);

		SoundboardUserState.applyScopePins(G1, [ref('1'), ref('2')], 7);
		expect(SoundboardUserState.pinsKnown(G1)).toBe(true);
		await SoundboardUserState.pin(G1, ref('9', 'personal'));
		expect(mocks.setPins).toHaveBeenCalledTimes(1);
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('1'), ref('2'), ref('9', 'personal')]);
	});

	it('keeps pins of different scopes apart', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [ref('1')], 1);
		SoundboardUserState.applyScopePins('dm', [ref('2')], 1);
		SoundboardUserState.applyScopePins(G2, [], 0);
		echoPins();
		await SoundboardUserState.pin(G2, ref('1'));
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
		expect(SoundboardUserState.pinsFor('dm')).toEqual([ref('2')]);
		expect(SoundboardUserState.pinsFor(G2)).toEqual([ref('1')]);
		expect(SoundboardUserState.pinsFor('unknown')).toEqual([]);
	});

	it('drains two scopes at once, each applying its own response', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [], 0);
		SoundboardUserState.applyScopePins(G2, [], 0);
		const settles = new Map<string, (s: unknown) => void>();
		mocks.setPins.mockImplementation((scope: string) => new Promise((r) => settles.set(scope, r)));
		const a = SoundboardUserState.pin(G1, ref('1'));
		const b = SoundboardUserState.pin(G2, ref('2'));
		expect(mocks.setPins).toHaveBeenCalledTimes(2);
		settles.get(G2)?.(pinResponse(G2, [ref('2')], 5, 2));
		await b;
		expect(SoundboardUserState.pinsFor(G2)).toEqual([ref('2')]);
		expect(SoundboardUserState.pinVersion.get(G2)).toBe(5);
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
		expect(SoundboardUserState.pinVersion.get(G1)).toBe(0);
		settles.get(G1)?.(pinResponse(G1, [ref('1')], 3, 3));
		await a;
		expect(SoundboardUserState.pinVersion.get(G1)).toBe(3);
		expect(SoundboardUserState.pinVersion.get(G2)).toBe(5);
	});

	it('restores only the scope whose write failed', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [ref('1')], 1);
		SoundboardUserState.applyScopePins(G2, [ref('2')], 1);
		mocks.setPins.mockImplementation(async (scope: string, slots: unknown) => {
			if (scope === G1) throw new Error('boom');
			return pinResponse(scope, slots, 2, 2);
		});
		await Promise.all([SoundboardUserState.unpin(G1, 0), SoundboardUserState.unpin(G2, 0)]);
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
		expect(SoundboardUserState.pinsFor(G2)).toEqual([null]);
		expect(mocks.createToast).toHaveBeenCalledTimes(1);
	});

	describe('applyScopePins', () => {
		it('applies slots and the version when no write is pending', () => {
			SoundboardUserState.applyScopePins(G1, [ref('1')], 4);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
			expect(SoundboardUserState.pinVersion.get(G1)).toBe(4);
			SoundboardUserState.applyScopePins(G1, [ref('2')], 3);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
			SoundboardUserState.applyScopePins(G1, [ref('2')], 4);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('2')]);
		});

		it('is ignored while that scope has a write in flight, but not for other scopes', () => {
			SoundboardUserState.applyMe(me(E, 1));
			SoundboardUserState.applyScopePins(G1, [], 0);
			mocks.setPins.mockImplementation(() => new Promise(() => {}));
			void SoundboardUserState.pin(G1, ref('1'));
			SoundboardUserState.applyScopePins(G1, [ref('7')], 1);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
			SoundboardUserState.applyScopePins(G2, [ref('8')], 1);
			expect(SoundboardUserState.pinsFor(G2)).toEqual([ref('8')]);
		});

		it('leaves scope pins alone when a state carries pins: []', () => {
			SoundboardUserState.applyScopePins(G1, [ref('1')], 1);
			SoundboardUserState.applyMe(me(E, 1, {pins: []}));
			SoundboardUserState.applyState(state(E, 2, {pins: []}));
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
		});
	});

	describe('same-scope races', () => {
		async function startWrite() {
			SoundboardUserState.applyMe(me(E, 1));
			SoundboardUserState.applyScopePins(G1, [], 0);
			let settle: (s: unknown) => void = () => {};
			mocks.setPins.mockImplementationOnce(() => new Promise((r) => (settle = r)));
			const write = SoundboardUserState.pin(G1, ref('1'));
			return {write, settle: (s: unknown) => settle(s)};
		}

		it('(a) a refetch lands during the write, then the response: resyncs once', async () => {
			const {write, settle} = await startWrite();
			SoundboardUserState.applyScopePins(G1, [ref('1'), ref('5')], 6);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
			settle(pinResponse(G1, [ref('1')], 5, 2));
			await write;
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
			expect(SoundboardUserState.pinsResync).toBe(1);
			SoundboardUserState.applyScopePins(G1, [ref('1'), ref('5')], 6);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1'), ref('5')]);
			expect(SoundboardUserState.pinVersion.get(G1)).toBe(6);
			expect(SoundboardUserState.pinsResync).toBe(1);
		});

		it('(b) the response arrives first, then the refetch', async () => {
			const {write, settle} = await startWrite();
			settle(pinResponse(G1, [ref('1')], 5, 2));
			await write;
			expect(SoundboardUserState.pinsResync).toBe(0);
			SoundboardUserState.applyScopePins(G1, [ref('1'), ref('5')], 6);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1'), ref('5')]);
			expect(SoundboardUserState.pinsResync).toBe(0);
		});

		it('(c) a refetch read before the write committed lands after the drain: dropped, no resync', async () => {
			const {write, settle} = await startWrite();
			settle(pinResponse(G1, [ref('1')], 5, 2));
			await write;
			SoundboardUserState.applyScopePins(G1, [], 4);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
			expect(SoundboardUserState.pinVersion.get(G1)).toBe(5);
			expect(SoundboardUserState.pinsResync).toBe(0);
		});

		it('(d) a refetch with a higher version lands after the drain: applied, no resync', async () => {
			const {write, settle} = await startWrite();
			settle(pinResponse(G1, [ref('1')], 5, 2));
			await write;
			SoundboardUserState.applyScopePins(G1, [ref('1'), ref('2')], 9);
			expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1'), ref('2')]);
			expect(SoundboardUserState.pinsResync).toBe(0);
		});
	});

	it('sends one PATCH with the last of five quick changes', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		mocks.updateSettings.mockResolvedValue(state(E, 2, {volume: 150}));
		for (const v of [110, 120, 130, 140, 150]) {
			SoundboardUserState.setVolume(v);
			await vi.advanceTimersByTimeAsync(60);
		}
		expect(mocks.updateSettings).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(400);
		expect(mocks.updateSettings).toHaveBeenCalledTimes(1);
		expect(mocks.updateSettings).toHaveBeenCalledWith({volume: 150});
		expect(SoundboardUserState.volume).toBe(150);
	});

	it('keeps one PATCH in flight and sends the latest queued value after it settles', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		let settleFirst: (s: unknown) => void = () => {};
		mocks.updateSettings.mockImplementationOnce(() => new Promise((r) => (settleFirst = r)));
		SoundboardUserState.setVolume(50);
		await vi.advanceTimersByTimeAsync(400);
		expect(mocks.updateSettings).toHaveBeenCalledTimes(1);

		SoundboardUserState.setVolume(80);
		SoundboardUserState.setVolume(120);
		await vi.advanceTimersByTimeAsync(400);
		expect(mocks.updateSettings).toHaveBeenCalledTimes(1);

		mocks.updateSettings.mockResolvedValueOnce(state(E, 3, {volume: 120}));
		settleFirst(state(E, 2, {volume: 50}));
		await vi.advanceTimersByTimeAsync(0);
		expect(SoundboardUserState.volume).toBe(120);
		expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
		expect(mocks.updateSettings).toHaveBeenLastCalledWith({volume: 120});
		await vi.advanceTimersByTimeAsync(1000);
		expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
		expect(SoundboardUserState.volume).toBe(120);
	});

	it('keeps the newer volume while the queued PATCH is still open', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		let settleFirst: (s: unknown) => void = () => {};
		let settleSecond: (s: unknown) => void = () => {};
		mocks.updateSettings
			.mockImplementationOnce(() => new Promise((r) => (settleFirst = r)))
			.mockImplementationOnce(() => new Promise((r) => (settleSecond = r)));
		SoundboardUserState.setVolume(50);
		await vi.advanceTimersByTimeAsync(400);
		SoundboardUserState.setVolume(120);
		await vi.advanceTimersByTimeAsync(400);
		settleFirst(state(E, 2, {volume: 50}));
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
		expect(SoundboardUserState.volume).toBe(120);
		settleSecond(state(E, 3, {volume: 120}));
		await vi.advanceTimersByTimeAsync(0);
		expect(SoundboardUserState.volume).toBe(120);
	});

	it('serializes concurrent pin changes into one PUT in flight and drains the latest', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [ref('1'), ref('2')], 1);
		const settles: Array<(s: unknown) => void> = [];
		mocks.setPins.mockImplementation(() => new Promise((r) => settles.push(r)));
		const a = SoundboardUserState.unpin(G1, 0);
		const b = SoundboardUserState.pin(G1, ref('3'));
		const c = SoundboardUserState.movePin(G1, 1, -1);
		expect(mocks.setPins).toHaveBeenCalledTimes(1);
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [null, ref('2')]);
		settles[0](pinResponse(G1, [null, ref('2')], 2, 2));
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.setPins).toHaveBeenCalledTimes(2);
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('2'), ref('3')]);
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('2'), ref('3')]);
		settles[1](pinResponse(G1, [ref('2'), ref('3')], 3, 3));
		await Promise.all([a, b, c]);
		expect(mocks.setPins).toHaveBeenCalledTimes(2);
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('2'), ref('3')]);
	});

	it('reverts optimistic pins when the PUT fails', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [ref('1')], 1);
		mocks.setPins.mockRejectedValue(new Error('boom'));
		await SoundboardUserState.unpin(G1, 0);
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('1')]);
		expect(mocks.createToast.mock.calls.at(-1)?.[0].children).toBe('save failed');
	});

	it('reverts a failed volume PATCH and shows the save error', async () => {
		SoundboardUserState.applyMe(me(E, 1, {volume: 90}));
		mocks.updateSettings.mockRejectedValue(new Error('boom'));
		SoundboardUserState.setVolume(20);
		await vi.advanceTimersByTimeAsync(400);
		expect(SoundboardUserState.volume).toBe(90);
		expect(mocks.createToast.mock.calls.at(-1)?.[0].children).toBe('save failed');
	});

	it('sends the queued value after a failure instead of reverting', async () => {
		SoundboardUserState.applyMe(me(E, 1, {volume: 90}));
		let failFirst: (e: unknown) => void = () => {};
		mocks.updateSettings.mockImplementationOnce(() => new Promise((_, reject) => (failFirst = reject)));
		SoundboardUserState.setVolume(20);
		await vi.advanceTimersByTimeAsync(400);
		SoundboardUserState.setVolume(40);
		await vi.advanceTimersByTimeAsync(400);
		mocks.updateSettings.mockResolvedValueOnce(state(E, 2, {volume: 40}));
		failFirst(new Error('boom'));
		await vi.advanceTimersByTimeAsync(0);
		expect(mocks.updateSettings).toHaveBeenLastCalledWith({volume: 40});
		expect(SoundboardUserState.volume).toBe(40);
		expect(mocks.createToast).not.toHaveBeenCalled();
	});

	it('keeps the local volume when an event arrives during a pending change', () => {
		SoundboardUserState.applyMe(me(E, 1, {volume: 100}));
		SoundboardUserState.setVolume(30);
		SoundboardUserState.applyState(state(E, 2, {volume: 70, favorites: [entry('5')]}));
		expect(SoundboardUserState.volume).toBe(30);
		expect(SoundboardUserState.isFavorite('5')).toBe(true);
	});

	it('restores defaults on reset', () => {
		SoundboardUserState.applyMe(me(E, 4, {volume: 20}));
		SoundboardUserState.applyScopePins(G1, [ref('1')], 3);
		SoundboardUserState.reset();
		expect(SoundboardUserState.volume).toBe(100);
		expect(SoundboardUserState.pinsFor(G1)).toEqual([]);
		expect(SoundboardUserState.pinVersion.size).toBe(0);
		expect(SoundboardUserState.pinsResync).toBe(0);
		expect(SoundboardUserState.epoch).toBeNull();
		expect(SoundboardUserState.revision).toBe(-1);
		expect(SoundboardUserState.loaded).toBe(false);
	});

	it('drops a favorite response or failure that arrives after reset', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		let settle: (s: unknown) => void = () => {};
		mocks.add.mockImplementationOnce(() => new Promise((r) => (settle = r)));
		const pending = SoundboardUserState.toggleFavorite(entry('5'));
		SoundboardUserState.reset();
		settle(state(E, 2, {favorites: [entry('5')]}));
		await pending;
		expect(SoundboardUserState.favorites).toEqual([]);
		expect(SoundboardUserState.epoch).toBeNull();

		let fail: (e: unknown) => void = () => {};
		mocks.add.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
		const failing = SoundboardUserState.toggleFavorite(entry('6'));
		SoundboardUserState.reset();
		fail(new Error('boom'));
		await failing;
		expect(mocks.createToast).not.toHaveBeenCalled();
	});

	it('drops a pin response after reset and starts a fresh drain for the next account', async () => {
		SoundboardUserState.applyMe(me(E, 1));
		SoundboardUserState.applyScopePins(G1, [ref('1')], 1);
		const settles: Array<(s: unknown) => void> = [];
		mocks.setPins.mockImplementation(() => new Promise((r) => settles.push(r)));
		const old = SoundboardUserState.pin(G1, ref('2'));
		SoundboardUserState.reset();
		SoundboardUserState.applyMe(me(E2, 1));
		expect(SoundboardUserState.pinsKnown(G1)).toBe(false);
		SoundboardUserState.applyScopePins(G1, [], 0);
		const fresh = SoundboardUserState.pin(G1, ref('9'));
		expect(mocks.setPins).toHaveBeenCalledTimes(2);
		expect(mocks.setPins).toHaveBeenLastCalledWith(G1, [ref('9')]);
		settles[0](pinResponse(G1, [ref('1'), ref('2')], 2, 2, E));
		await old;
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('9')]);
		expect(SoundboardUserState.epoch).toBe(E2);
		settles[1](pinResponse(G1, [ref('9')], 2, 2, E2));
		await fresh;
		expect(SoundboardUserState.pinsFor(G1)).toEqual([ref('9')]);
		expect(SoundboardUserState.revision).toBe(2);
		expect(mocks.setPins).toHaveBeenCalledTimes(2);
	});

	it('drops a volume response after reset', async () => {
		SoundboardUserState.applyMe(me(E, 1, {volume: 90}));
		let settle: (s: unknown) => void = () => {};
		mocks.updateSettings.mockImplementationOnce(() => new Promise((r) => (settle = r)));
		SoundboardUserState.setVolume(20);
		await vi.advanceTimersByTimeAsync(400);
		SoundboardUserState.reset();
		settle(state(E, 2, {volume: 20}));
		await vi.advanceTimersByTimeAsync(0);
		expect(SoundboardUserState.volume).toBe(100);
		expect(SoundboardUserState.epoch).toBeNull();
		expect(SoundboardUserState.loaded).toBe(false);
	});
});
