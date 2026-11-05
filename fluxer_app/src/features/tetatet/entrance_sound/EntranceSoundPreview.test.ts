// SPDX-License-Identifier: AGPL-3.0-or-later

import {EntranceSoundPreview} from '@app/features/tetatet/entrance_sound/EntranceSoundPreview';
import type {SoundboardPreviewPlayer} from '@app/features/tetatet/soundboard/editor/SoundboardEditorFlow';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const CEILING = 10 ** (-1 / 20);

function makePlayer() {
	let finish: (() => void) | null = null;
	let elapsed: number | null = null;
	const player = {
		play: vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		),
		stop: vi.fn(() => {
			elapsed = null;
			const done = finish;
			finish = null;
			done?.();
		}),
		setGainRatio: vi.fn(),
		getElapsedSeconds: vi.fn(() => elapsed),
		dispose: vi.fn(),
	} satisfies SoundboardPreviewPlayer;
	return {
		player,
		startPlaying: () => {
			elapsed = 0.1;
		},
		end: () => {
			elapsed = null;
			finish?.();
			finish = null;
		},
	};
}

function setup(peak = 0.5) {
	const fake = makePlayer();
	const render = vi.fn(() => ({wav: new Blob(['x']), samples: new Float32Array([peak, -peak]), sampleRate: 48_000}));
	const preview = new EntranceSoundPreview(() => fake.player, render);
	const request = {source: {sampleRate: 48_000, channels: [new Float32Array(10)]}, startSeconds: 0, endSeconds: 1};
	return {fake, render, preview, request};
}

describe('EntranceSoundPreview', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('scales the playing clip when the gain changes and does not restart it', async () => {
		const {fake, render, preview, request} = setup();
		const done = preview.play({...request, gainDb: 0});
		fake.startPlaying();
		await vi.advanceTimersByTimeAsync(20);
		fake.player.setGainRatio.mockClear();

		preview.setGain(-6);
		expect(fake.player.setGainRatio).toHaveBeenLastCalledWith(10 ** (-6 / 20));
		preview.setGain(3);
		expect(fake.player.setGainRatio).toHaveBeenLastCalledWith(10 ** (3 / 20));

		expect(fake.player.play).toHaveBeenCalledTimes(1);
		expect(fake.player.stop).not.toHaveBeenCalled();
		expect(render).toHaveBeenCalledTimes(1);

		fake.end();
		await done;
	});

	it('caps the live boost so the peak stays under the limiter ceiling', async () => {
		const {fake, preview, request} = setup(0.5);
		void preview.play({...request, gainDb: 0});
		fake.startPlaying();
		await vi.advanceTimersByTimeAsync(20);
		preview.setGain(12);
		expect(fake.player.setGainRatio).toHaveBeenLastCalledWith(CEILING / 0.5);
	});

	it('applies a change made before the clip has started once it starts', async () => {
		const {fake, preview, request} = setup();
		void preview.play({...request, gainDb: 0});
		preview.setGain(-3);
		await vi.advanceTimersByTimeAsync(30);
		expect(fake.player.setGainRatio).not.toHaveBeenCalled();
		fake.startPlaying();
		await vi.advanceTimersByTimeAsync(20);
		expect(fake.player.setGainRatio).toHaveBeenLastCalledWith(10 ** (-3 / 20));
	});

	it('keeps waiting for a slow decode and applies the change when the clip starts', async () => {
		const {fake, preview, request} = setup();
		void preview.play({...request, gainDb: 0});
		preview.setGain(-3);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(fake.player.setGainRatio).not.toHaveBeenCalled();
		fake.startPlaying();
		await vi.advanceTimersByTimeAsync(20);
		expect(fake.player.setGainRatio).toHaveBeenLastCalledWith(10 ** (-3 / 20));
	});

	it('does nothing when no clip is playing', () => {
		const {fake, preview} = setup();
		preview.setGain(5);
		expect(fake.player.setGainRatio).not.toHaveBeenCalled();
		expect(fake.player.play).not.toHaveBeenCalled();
	});

	it('forgets the playing clip after stop, so a later change is ignored', async () => {
		const {fake, preview, request} = setup();
		const done = preview.play({...request, gainDb: 0});
		fake.startPlaying();
		await vi.advanceTimersByTimeAsync(20);
		preview.stop();
		await done;
		fake.player.setGainRatio.mockClear();
		preview.setGain(6);
		await vi.advanceTimersByTimeAsync(50);
		expect(fake.player.setGainRatio).not.toHaveBeenCalled();
	});

	it('renders the next play at the new gain', async () => {
		const {fake, render, preview, request} = setup();
		const first = preview.play({...request, gainDb: 0});
		preview.setGain(6);
		fake.end();
		await first;
		void preview.play({...request, gainDb: 6});
		expect(render).toHaveBeenLastCalledWith(expect.objectContaining({gainDb: 6}));
	});

	it('disposes the player', () => {
		const {fake, preview, request} = setup();
		void preview.play({...request, gainDb: 0});
		preview.dispose();
		expect(fake.player.dispose).toHaveBeenCalledTimes(1);
		expect(preview.getElapsedSeconds()).toBeNull();
	});
});
