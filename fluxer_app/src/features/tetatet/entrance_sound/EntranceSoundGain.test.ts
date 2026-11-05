// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ENTRANCE_SOUND_GAIN_MAX_DB,
	ENTRANCE_SOUND_GAIN_MIN_DB,
	ENTRANCE_SOUND_LIMITER_CEILING,
	renderEntranceSoundSlice,
	sourceFromAudioBuffer,
} from '@app/features/tetatet/entrance_sound/EntranceSoundGain';
import {describe, expect, it} from 'vitest';

const RATE = 48_000;
const CEILING_INT16 = Math.floor(ENTRANCE_SOUND_LIMITER_CEILING * 32767);

function sine(amplitude: number, seconds = 0.5, rate = RATE): Float32Array {
	const out = new Float32Array(Math.round(seconds * rate));
	for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / rate);
	return out;
}

async function readPcm(wav: Blob): Promise<Int16Array> {
	const bytes = new Uint8Array(await wav.arrayBuffer());
	const view = new DataView(bytes.buffer);
	expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('RIFF');
	expect(view.getUint16(22, true)).toBe(1);
	const pcm = new Int16Array(view.getUint32(40, true) / 2);
	for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(44 + i * 2, true);
	return pcm;
}

function peak(pcm: Int16Array): number {
	let max = 0;
	for (const v of pcm) max = Math.max(max, Math.abs(v));
	return max;
}

const render = (gainDb: number, channels = [sine(0.5)], start = 0, end = 0.5, rate = RATE) =>
	renderEntranceSoundSlice({source: {sampleRate: rate, channels}, startSeconds: start, endSeconds: end, gainDb});

describe('renderEntranceSoundSlice', () => {
	it('leaves a quiet clip unchanged at 0 dB', async () => {
		const {wav} = render(0);
		const pcm = await readPcm(wav);
		expect(pcm.length).toBe(RATE / 2);
		expect(Math.abs(peak(pcm) - 0.5 * 32767)).toBeLessThanOrEqual(2);
	});

	it('writes the gain into the saved samples', async () => {
		const down = peak(await readPcm(render(-6).wav));
		expect(Math.abs(down - 0.5 * 10 ** (-6 / 20) * 32767)).toBeLessThanOrEqual(3);
		const up = peak(await readPcm(render(3).wav));
		expect(Math.abs(up - 0.5 * 10 ** (3 / 20) * 32767)).toBeLessThanOrEqual(3);
	});

	it('keeps the saved peak under -1 dBFS when the gain would clip', async () => {
		for (const gainDb of [6, ENTRANCE_SOUND_GAIN_MAX_DB]) {
			const pcm = await readPcm(render(gainDb).wav);
			expect(peak(pcm)).toBeLessThanOrEqual(CEILING_INT16 + 1);
			expect(peak(pcm)).toBeGreaterThan(CEILING_INT16 * 0.95);
		}
		const hot = await readPcm(render(0, [sine(1)]).wav);
		expect(peak(hot)).toBeLessThanOrEqual(CEILING_INT16 + 1);
	});

	it('clamps a gain outside -12 to +12 dB', async () => {
		const low = peak(await readPcm(render(-40).wav));
		const floor = peak(await readPcm(render(ENTRANCE_SOUND_GAIN_MIN_DB).wav));
		expect(low).toBe(floor);
	});

	it('returns the same samples the preview plays and the file holds', async () => {
		const {wav, samples} = render(4);
		const pcm = await readPcm(wav);
		expect(pcm.length).toBe(samples.length);
		for (const i of [0, 100, 5_000, samples.length - 1]) {
			expect(Math.abs(pcm[i]! - samples[i]! * 32767)).toBeLessThanOrEqual(1);
		}
	});

	it('cuts the selection and mixes stereo down to mono', async () => {
		const left = sine(0.4, 1);
		const right = new Float32Array(left.length);
		const {wav} = render(0, [left, right], 0.25, 0.75);
		const pcm = await readPcm(wav);
		expect(pcm.length).toBe(RATE / 2);
		expect(Math.abs(peak(pcm) - 0.2 * 32767)).toBeLessThanOrEqual(3);
	});

	it('keeps the source sample rate', () => {
		expect(render(0, [sine(0.5, 0.5, 44_100)], 0, 0.5, 44_100).sampleRate).toBe(44_100);
	});
});

describe('sourceFromAudioBuffer', () => {
	it('reads every channel and the sample rate', () => {
		const channels = [new Float32Array([1]), new Float32Array([2])];
		const buffer = {
			sampleRate: 44_100,
			numberOfChannels: 2,
			getChannelData: (c: number) => channels[c],
		} as unknown as AudioBuffer;
		expect(sourceFromAudioBuffer(buffer)).toEqual({sampleRate: 44_100, channels});
	});
});
