// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	applyGainDb,
	downmixToMono,
	limitPeaks,
	SOUNDBOARD_LIMITER_THRESHOLD,
} from '@app/features/tetatet/soundboard/editor/SoundboardDsp';
import {describe, expect, it} from 'vitest';

function sine(rate: number, seconds: number, amplitude: number, hz = 440): Float32Array {
	const out = new Float32Array(Math.floor(rate * seconds));
	for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate);
	return out;
}

function maxAbs(samples: Float32Array): number {
	let max = 0;
	for (const sample of samples) max = Math.max(max, Math.abs(sample));
	return max;
}

describe('SoundboardDsp', () => {
	it('downmixes by averaging the channels', () => {
		const mono = downmixToMono([new Float32Array([1, 0.5, -1]), new Float32Array([0, 0.5, -0.5])]);
		expect(Array.from(mono)).toEqual([0.5, 0.5, -0.75]);
	});

	it('returns a copy for a single channel and an empty array for none', () => {
		const input = new Float32Array([0.25, -0.25]);
		const mono = downmixToMono([input]);
		expect(mono).not.toBe(input);
		expect(Array.from(mono)).toEqual([0.25, -0.25]);
		expect(downmixToMono([]).length).toBe(0);
	});

	it('applies gain in dB and clamps it to -12..+12', () => {
		const input = new Float32Array([0.1]);
		expect(applyGainDb(input, 0)[0]).toBeCloseTo(0.1, 6);
		expect(applyGainDb(input, 6)[0]).toBeCloseTo(0.1 * 10 ** (6 / 20), 5);
		expect(applyGainDb(input, 40)[0]).toBeCloseTo(0.1 * 10 ** (12 / 20), 5);
		expect(applyGainDb(input, -40)[0]).toBeCloseTo(0.1 * 10 ** (-12 / 20), 5);
		expect(input[0]).toBeCloseTo(0.1, 6);
	});

	it('leaves a quiet signal untouched', () => {
		const input = sine(48_000, 0.2, 0.3);
		const out = limitPeaks(input, 48_000);
		for (let i = 0; i < input.length; i++) expect(out[i]).toBeCloseTo(input[i]!, 6);
	});

	it('keeps a hot signal at or under -1 dBFS', () => {
		const out = limitPeaks(sine(44_100, 1, 3), 44_100);
		expect(maxAbs(out)).toBeLessThanOrEqual(SOUNDBOARD_LIMITER_THRESHOLD + 1e-6);
		expect(maxAbs(out)).toBeGreaterThan(0.8);
	});

	it('is deterministic', () => {
		const input = sine(48_000, 0.5, 2);
		expect(Array.from(limitPeaks(input, 48_000))).toEqual(Array.from(limitPeaks(input, 48_000)));
	});

	it('handles empty input', () => {
		expect(limitPeaks(new Float32Array(0), 48_000).length).toBe(0);
	});
});
