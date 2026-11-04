// SPDX-License-Identifier: AGPL-3.0-or-later

import {createBrowserPreviewPlayer} from '@app/features/tetatet/soundboard/editor/SoundboardPreviewPlayer';
import {describe, expect, it, vi} from 'vitest';

function makeContext() {
	const sources: Array<{
		buffer: unknown;
		connect: ReturnType<typeof vi.fn>;
		disconnect: ReturnType<typeof vi.fn>;
		start: ReturnType<typeof vi.fn>;
		stop: ReturnType<typeof vi.fn>;
		onended: (() => void) | null;
	}> = [];
	const gains: Array<{
		gain: {value: number; setTargetAtTime: ReturnType<typeof vi.fn>};
		connect: ReturnType<typeof vi.fn>;
		disconnect: ReturnType<typeof vi.fn>;
	}> = [];
	const destination = {};
	const state = {currentTime: 10, closed: 0, created: 0};
	class FakeContext {
		state = 'running';
		destination = destination;
		constructor() {
			state.created++;
		}
		get currentTime() {
			return state.currentTime;
		}
		resume = vi.fn(async () => {});
		decodeAudioData = vi.fn(async () => ({duration: 2}));
		createBufferSource() {
			const source = {
				buffer: null,
				connect: vi.fn(),
				disconnect: vi.fn(),
				start: vi.fn(),
				stop: vi.fn(),
				onended: null,
			};
			sources.push(source);
			return source;
		}
		createGain() {
			const gain = {gain: {value: 1, setTargetAtTime: vi.fn()}, connect: vi.fn(), disconnect: vi.fn()};
			gains.push(gain);
			return gain;
		}
		close = vi.fn(async () => {
			state.closed++;
		});
	}
	return {sources, gains, state, destination, ctor: FakeContext as unknown as new () => AudioContext};
}

const blob = new Blob([new Uint8Array(4)]);

async function started(player: ReturnType<typeof createBrowserPreviewPlayer>) {
	const done = player.play(blob);
	await vi.waitFor(() => expect(player.getElapsedSeconds()).not.toBeNull());
	return {done};
}

describe('createBrowserPreviewPlayer', () => {
	it('routes the source through a gain node', async () => {
		const {ctor, sources, gains, destination} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const {done} = await started(player);
		expect(sources[0]!.connect).toHaveBeenCalledWith(gains[0]);
		expect(gains[0]!.connect).toHaveBeenCalledWith(destination);
		player.stop();
		await done;
	});

	it('changes gain with a smoothed ramp and never stops or recreates the source', async () => {
		const {ctor, sources, gains} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const {done} = await started(player);
		player.setGainRatio(1.5);
		player.setGainRatio(0.5);
		expect(gains[0]!.gain.setTargetAtTime).toHaveBeenCalledTimes(2);
		expect(gains[0]!.gain.setTargetAtTime.mock.calls[0]![0]).toBe(1.5);
		expect(gains[0]!.gain.setTargetAtTime.mock.calls[0]![2]).toBeGreaterThan(0);
		expect(gains[0]!.gain.value).toBe(1);
		expect(sources).toHaveLength(1);
		expect(sources[0]!.stop).not.toHaveBeenCalled();
		expect(sources[0]!.start).toHaveBeenCalledTimes(1);
		player.stop();
		await done;
	});

	it('ignores gain changes when nothing is playing', () => {
		const {ctor, gains} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		player.setGainRatio(2);
		expect(gains).toHaveLength(0);
	});

	it('reads the elapsed time from the audio clock and clamps it to the clip length', async () => {
		const {ctor, state} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const {done} = await started(player);
		expect(player.getElapsedSeconds()).toBe(0);
		state.currentTime = 10.75;
		expect(player.getElapsedSeconds()).toBeCloseTo(0.75, 6);
		state.currentTime = 99;
		expect(player.getElapsedSeconds()).toBe(2);
		player.stop();
		await done;
		expect(player.getElapsedSeconds()).toBeNull();
	});

	it('resolves and clears the position when the source ends', async () => {
		const {ctor, sources} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const {done} = await started(player);
		sources[0]!.onended?.();
		await done;
		expect(player.getElapsedSeconds()).toBeNull();
	});

	it('a second play replaces the first without leaving two sources running', async () => {
		const {ctor, sources} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const {done: firstDone} = await started(player);
		const second = player.play(blob);
		await vi.waitFor(() => expect(sources).toHaveLength(2));
		expect(sources[0]!.stop).toHaveBeenCalled();
		await firstDone;
		player.stop();
		await second;
	});

	it('a play interrupted while decoding never starts a source', async () => {
		const {ctor, sources} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const pending = player.play(blob);
		player.stop();
		await pending;
		expect(sources).toHaveLength(0);
	});

	it('closes the context on dispose', async () => {
		const {ctor, state} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const {done} = await started(player);
		player.dispose();
		await done;
		expect(state.closed).toBe(1);
	});

	it('fades out on stop and disconnects the fading nodes even if the context is disposed first', async () => {
		const {ctor, sources, gains} = makeContext();
		const player = createBrowserPreviewPlayer(() => ctor);
		const {done} = await started(player);
		player.stop();
		await done;
		expect(gains[0]!.gain.setTargetAtTime).toHaveBeenCalledWith(0, expect.any(Number), expect.any(Number));
		expect(sources[0]!.stop).toHaveBeenCalledWith(expect.any(Number));
		expect(sources[0]!.disconnect).not.toHaveBeenCalled();
		player.dispose();
		expect(sources[0]!.disconnect).toHaveBeenCalled();
		expect(gains[0]!.disconnect).toHaveBeenCalled();
	});

	it('throws when no AudioContext exists', async () => {
		const player = createBrowserPreviewPlayer(() => null);
		await expect(player.play(blob)).rejects.toThrow();
	});
});
