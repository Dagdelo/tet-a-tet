// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	computePlayheadSeconds,
	liveGainRatio,
	peakOf,
	quantizeSeconds,
	startPlayheadLoop,
} from '@app/features/tetatet/soundboard/editor/SoundboardPlayhead';
import {describe, expect, it, vi} from 'vitest';

describe('computePlayheadSeconds', () => {
	it('moves from the trim start', () => {
		expect(computePlayheadSeconds(0, 1, 3)).toBe(1);
		expect(computePlayheadSeconds(0.5, 1, 3)).toBe(1.5);
	});
	it('stays inside the trimmed region', () => {
		expect(computePlayheadSeconds(10, 1, 3)).toBe(3);
		expect(computePlayheadSeconds(-4, 1, 3)).toBe(1);
		expect(computePlayheadSeconds(Number.NaN, 1, 3)).toBe(1);
	});
});

describe('quantizeSeconds', () => {
	it('steps down to the grid', () => {
		expect(quantizeSeconds(0.74, 0.25)).toBe(0.5);
		expect(quantizeSeconds(0.25, 0.25)).toBe(0.25);
	});
});

describe('liveGainRatio', () => {
	it('is the linear ratio when there is headroom', () => {
		expect(liveGainRatio(6, 0.1, 0.89)).toBeCloseTo(10 ** (6 / 20), 6);
		expect(liveGainRatio(-6, 0.5, 0.89)).toBeCloseTo(10 ** (-6 / 20), 6);
	});
	it('is capped by the ceiling', () => {
		expect(liveGainRatio(12, 0.8, 0.89)).toBeCloseTo(0.89 / 0.8, 6);
	});
	it('handles a silent clip', () => {
		expect(liveGainRatio(6, 0, 0.89)).toBeCloseTo(10 ** (6 / 20), 6);
	});
});

describe('peakOf', () => {
	it('is the absolute maximum', () => {
		expect(peakOf(new Float32Array([0.1, -0.7, 0.3]))).toBeCloseTo(0.7, 6);
		expect(peakOf(new Float32Array(0))).toBe(0);
	});
});

function fakeFrames() {
	let next = 1;
	const pending = new Map<number, () => void>();
	return {
		request: (cb: () => void) => {
			const id = next++;
			pending.set(id, cb);
			return id;
		},
		cancel: vi.fn((id: number) => {
			pending.delete(id);
		}),
		run: () => {
			const callbacks = [...pending.values()];
			pending.clear();
			for (const cb of callbacks) cb();
		},
		size: () => pending.size,
	};
}

describe('startPlayheadLoop', () => {
	it('reads the audio clock every frame and reports the playhead inside the trim', () => {
		const frames = fakeFrames();
		let elapsed: number | null = 0;
		const seen: Array<number | null> = [];
		const stop = startPlayheadLoop({
			getElapsed: () => elapsed,
			startSeconds: 1,
			endSeconds: 2,
			onFrame: (value) => seen.push(value),
			reducedMotion: false,
			requestFrame: frames.request,
			cancelFrame: frames.cancel,
		});
		frames.run();
		elapsed = 0.3;
		frames.run();
		elapsed = 5;
		frames.run();
		expect(seen).toEqual([1, 1.3, 2]);
		stop();
	});

	it('steps in coarse increments with reduced motion', () => {
		const frames = fakeFrames();
		let elapsed = 0;
		const seen: Array<number | null> = [];
		startPlayheadLoop({
			getElapsed: () => elapsed,
			startSeconds: 0,
			endSeconds: 5,
			onFrame: (value) => seen.push(value),
			reducedMotion: true,
			requestFrame: frames.request,
			cancelFrame: frames.cancel,
		});
		for (const t of [0.01, 0.1, 0.26, 0.4, 0.51]) {
			elapsed = t;
			frames.run();
		}
		expect(seen).toEqual([0, 0, 0.25, 0.25, 0.5]);
	});

	it('reports null when nothing plays', () => {
		const frames = fakeFrames();
		const seen: Array<number | null> = [];
		startPlayheadLoop({
			getElapsed: () => null,
			startSeconds: 0,
			endSeconds: 1,
			onFrame: (value) => seen.push(value),
			reducedMotion: false,
			requestFrame: frames.request,
			cancelFrame: frames.cancel,
		});
		frames.run();
		expect(seen).toEqual([null]);
	});

	it('cancels the pending frame and stops scheduling when stopped', () => {
		const frames = fakeFrames();
		const onFrame = vi.fn();
		const stop = startPlayheadLoop({
			getElapsed: () => 0,
			startSeconds: 0,
			endSeconds: 1,
			onFrame,
			reducedMotion: false,
			requestFrame: frames.request,
			cancelFrame: frames.cancel,
		});
		frames.run();
		expect(frames.size()).toBe(1);
		stop();
		expect(frames.cancel).toHaveBeenCalledTimes(1);
		expect(frames.size()).toBe(0);
		frames.run();
		expect(onFrame).toHaveBeenCalledTimes(1);
	});

	it('does not reschedule when stopped from inside a frame callback', () => {
		const frames = fakeFrames();
		let stop: () => void = () => {};
		stop = startPlayheadLoop({
			getElapsed: () => 0,
			startSeconds: 0,
			endSeconds: 1,
			onFrame: () => stop(),
			reducedMotion: false,
			requestFrame: frames.request,
			cancelFrame: frames.cancel,
		});
		frames.run();
		expect(frames.size()).toBe(0);
	});
});
