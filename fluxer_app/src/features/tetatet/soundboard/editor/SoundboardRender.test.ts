// SPDX-License-Identifier: AGPL-3.0-or-later

import {SOUNDBOARD_LIMITER_THRESHOLD} from '@app/features/tetatet/soundboard/editor/SoundboardDsp';
import {
	renderSoundboardClip,
	SoundboardRenderError,
	type SoundboardSource,
	toEncodableBuffer,
} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {encodeAudioBufferSliceToWav} from '@app/features/voice/utils/AudioWavEncode';
import {describe, expect, it, vi} from 'vitest';

function sine(rate: number, seconds: number, amplitude: number): Float32Array {
	const out = new Float32Array(Math.floor(rate * seconds));
	for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 440 * i) / rate);
	return out;
}

function square(rate: number, seconds: number, amplitude: number): Float32Array {
	const out = new Float32Array(Math.floor(rate * seconds));
	const half = Math.floor(rate / 200);
	for (let i = 0; i < out.length; i++) out[i] = Math.floor(i / half) % 2 === 0 ? amplitude : -amplitude;
	return out;
}

interface ParsedWav {
	sampleRate: number;
	channels: number;
	bits: number;
	samples: Int16Array;
}

async function parseWav(blob: Blob): Promise<ParsedWav> {
	const buffer = await blob.arrayBuffer();
	const view = new DataView(buffer);
	const tag = (offset: number) => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
	expect(tag(0)).toBe('RIFF');
	expect(tag(8)).toBe('WAVE');
	expect(tag(36)).toBe('data');
	const dataBytes = view.getUint32(40, true);
	const samples = new Int16Array(dataBytes / 2);
	for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(44 + i * 2, true);
	return {
		sampleRate: view.getUint32(24, true),
		channels: view.getUint16(22, true),
		bits: view.getUint16(34, true),
		samples,
	};
}

function rmsDb(samples: ArrayLike<number>, scale = 1): number {
	let sum = 0;
	for (let i = 0; i < samples.length; i++) sum += (samples[i]! / scale) ** 2;
	return 10 * Math.log10(sum / samples.length);
}

const MAX_INT16 = Math.round(SOUNDBOARD_LIMITER_THRESHOLD * 32767);
const TRIMS: Array<[number, number]> = [
	[0, 1],
	[0.5, 3],
	[0, 5.2],
];

function makeSource(rate: number, kind: 'sine' | 'square'): SoundboardSource {
	const data = kind === 'sine' ? sine(rate, 6, 0.4) : square(rate, 6, 0.95);
	return {sampleRate: rate, channels: [data]};
}

describe('renderSoundboardClip', () => {
	for (const rate of [44_100, 48_000]) {
		for (const [start, end] of TRIMS) {
			for (const gainDb of [-12, 0, 12]) {
				it(`renders ${start}-${end}s at ${gainDb} dB from ${rate} Hz`, async () => {
					const clip = await renderSoundboardClip({
						source: makeSource(rate, 'sine'),
						startSeconds: start,
						endSeconds: end,
						gainDb,
					});
					const wav = await parseWav(clip.wav);
					expect(wav.channels).toBe(1);
					expect(wav.bits).toBe(16);
					expect(wav.sampleRate).toBe(rate);
					expect(Math.abs((wav.samples.length / wav.sampleRate) * 1000 - (end - start) * 1000)).toBeLessThanOrEqual(20);
					expect(wav.samples.length).toBe(clip.frameCount);
					expect(Math.abs(rmsDb(wav.samples, 32768) - rmsDb(clip.samples))).toBeLessThanOrEqual(1);
					for (const sample of wav.samples) expect(Math.abs(sample)).toBeLessThanOrEqual(MAX_INT16);
				});
			}
		}
	}

	it('ends a clipping square wave at +12 dB at or under -1 dBFS', async () => {
		for (const rate of [44_100, 48_000]) {
			const clip = await renderSoundboardClip({
				source: makeSource(rate, 'square'),
				startSeconds: 0,
				endSeconds: 1,
				gainDb: 12,
			});
			const wav = await parseWav(clip.wav);
			const peak = Math.max(...Array.from(wav.samples, (sample) => Math.abs(sample))) / 32768;
			expect(20 * Math.log10(peak)).toBeLessThanOrEqual(-1 + 1e-3);
		}
	});

	it('calls the injected resample exactly once for a 96 kHz source', async () => {
		const resample = vi.fn(async (samples: Float32Array, _sourceRate: number) => {
			const out = new Float32Array(Math.ceil(samples.length / 2));
			for (let i = 0; i < out.length; i++) out[i] = samples[i * 2] ?? 0;
			return out;
		});
		const clip = await renderSoundboardClip({
			source: {sampleRate: 96_000, channels: [sine(96_000, 2, 0.3)]},
			startSeconds: 0,
			endSeconds: 1,
			gainDb: 0,
			resample,
		});
		expect(resample).toHaveBeenCalledTimes(1);
		expect(resample.mock.calls[0]![1]).toBe(96_000);
		expect(clip.sampleRate).toBe(48_000);
		expect(Math.abs(clip.durationMs - 1000)).toBeLessThanOrEqual(20);
	});

	it('does not resample at or under 48 kHz', async () => {
		const resample = vi.fn(async (samples: Float32Array) => samples);
		await renderSoundboardClip({
			source: makeSource(48_000, 'sine'),
			startSeconds: 0,
			endSeconds: 1,
			gainDb: 0,
			resample,
		});
		expect(resample).not.toHaveBeenCalled();
	});

	it('downmixes stereo to mono', async () => {
		const left = sine(48_000, 1, 0.4);
		const right = new Float32Array(left.length);
		const clip = await renderSoundboardClip({
			source: {sampleRate: 48_000, channels: [left, right]},
			startSeconds: 0,
			endSeconds: 1,
			gainDb: 0,
		});
		expect(clip.samples[12]).toBeCloseTo(left[12]! / 2, 5);
	});

	it('gives 499,244 bytes for 5.2 s at 48 kHz', async () => {
		const clip = await renderSoundboardClip({
			source: makeSource(48_000, 'sine'),
			startSeconds: 0,
			endSeconds: 5.2,
			gainDb: 0,
		});
		expect(clip.wav.size).toBe(499_244);
	});

	it('rejects a 5.3 s selection and a selection under 0.1 s', async () => {
		const source = makeSource(48_000, 'sine');
		await expect(renderSoundboardClip({source, startSeconds: 0, endSeconds: 5.3, gainDb: 0})).rejects.toMatchObject({
			reason: 'duration',
		});
		await expect(renderSoundboardClip({source, startSeconds: 1, endSeconds: 1.05, gainDb: 0})).rejects.toBeInstanceOf(
			SoundboardRenderError,
		);
	});

	it('encoder reads only the adapter members the plan lists', () => {
		const reads = new Set<string | symbol>();
		const adapter = toEncodableBuffer(sine(48_000, 0.5, 0.4), 48_000);
		const spy = new Proxy(adapter, {
			get(target, prop, receiver) {
				reads.add(prop);
				return Reflect.get(target, prop, receiver);
			},
		});
		const blob = encodeAudioBufferSliceToWav(spy, {startSeconds: 0, endSeconds: spy.duration, downmixToMono: true});
		expect(blob.size).toBe(44 + 24_000 * 2);
		expect(Array.from(reads).sort()).toEqual(['duration', 'getChannelData', 'numberOfChannels', 'sampleRate']);
	});

	it('adapter exposes one channel and throws for others', () => {
		const samples = new Float32Array(10);
		const adapter = toEncodableBuffer(samples, 8_000);
		expect(adapter.getChannelData(0)).toBe(samples);
		expect(() => adapter.getChannelData(1)).toThrow(RangeError);
	});
});
