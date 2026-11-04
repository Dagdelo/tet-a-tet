// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/voice/engine/VoiceSharedAudioContext', () => ({resolveAudioContextConstructor: () => null}));

import {decodeSoundboardSource} from '@app/features/tetatet/soundboard/editor/SoundboardDecode';
import {SOUNDBOARD_MAX_SOURCE_BYTES} from '@app/features/tetatet/soundboard/editor/SoundboardFileValidation';

function makeFakeContext(decode: () => Promise<unknown>) {
	const state = {created: 0, closed: 0};
	class FakeContext {
		constructor() {
			state.created++;
		}
		decodeAudioData = vi.fn(decode);
		close = vi.fn(async () => {
			state.closed++;
		});
	}
	return {state, ctor: FakeContext as unknown as new () => AudioContext};
}

const decodedBuffer = (channels: Array<Float32Array>, sampleRate: number) => ({
	sampleRate,
	numberOfChannels: channels.length,
	getChannelData: (c: number) => channels[c]!,
});

function wavBytes(length: number): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(length);
	bytes.set([0x52, 0x49, 0x46, 0x46], 0);
	bytes.set([0x57, 0x41, 0x56, 0x45], 8);
	return bytes;
}

function wavFile(name = 'a.wav'): File {
	return new File([wavBytes(16)], name);
}

describe('decodeSoundboardSource', () => {
	it('rejects an 11 MiB file before reading it or creating a context', async () => {
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([], 48_000));
		const arrayBuffer = vi.fn();
		const slice = vi.fn();
		const big = {size: 11 * 1024 * 1024, arrayBuffer, slice} as unknown as File;
		expect(big.size).toBeGreaterThan(SOUNDBOARD_MAX_SOURCE_BYTES);
		await expect(decodeSoundboardSource(big, ctor)).rejects.toMatchObject({reason: 'too_large'});
		expect(arrayBuffer).not.toHaveBeenCalled();
		expect(slice).not.toHaveBeenCalled();
		expect(state.created).toBe(0);
	});

	it('accepts a file of exactly the cap and rejects one byte over', async () => {
		const decode = async () => decodedBuffer([new Float32Array([0.5])], 48_000);
		const atCap = new File([wavBytes(SOUNDBOARD_MAX_SOURCE_BYTES)], 'at.wav');
		const over = new File([wavBytes(SOUNDBOARD_MAX_SOURCE_BYTES + 1)], 'over.wav');
		await expect(decodeSoundboardSource(atCap, makeFakeContext(decode).ctor)).resolves.toBeDefined();
		await expect(decodeSoundboardSource(over, makeFakeContext(decode).ctor)).rejects.toMatchObject({
			reason: 'too_large',
		});
	});

	it('rejects a non-audio file by content, whatever its name or type, before decoding', async () => {
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([new Float32Array([0.5])], 48_000));
		const text = new File(['hello world, not audio'], 'song.wav', {type: 'audio/wav'});
		await expect(decodeSoundboardSource(text, ctor)).rejects.toMatchObject({reason: 'not_audio'});
		expect(state.created).toBe(0);
	});

	it('rejects an empty file', async () => {
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([], 48_000));
		await expect(decodeSoundboardSource(new File([], 'a.wav'), ctor)).rejects.toMatchObject({reason: 'empty'});
		expect(state.created).toBe(0);
	});

	it('copies the channels out and closes the context once on success', async () => {
		const left = new Float32Array([0.1, 0.2]);
		const right = new Float32Array([0.3, 0.4]);
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([left, right], 44_100));
		const source = await decodeSoundboardSource(wavFile(), ctor);
		expect(source.sampleRate).toBe(44_100);
		expect(source.channels).toHaveLength(2);
		expect(source.channels[0]).not.toBe(left);
		expect(Array.from(source.channels[1]!)).toEqual([Math.fround(0.3), Math.fround(0.4)]);
		expect(state.created).toBe(1);
		expect(state.closed).toBe(1);
	});

	it('closes the context once when decodeAudioData rejects', async () => {
		const {state, ctor} = makeFakeContext(async () => {
			throw new Error('bad data');
		});
		await expect(decodeSoundboardSource(wavFile('a.bin'), ctor)).rejects.toMatchObject({reason: 'decode'});
		expect(state.created).toBe(1);
		expect(state.closed).toBe(1);
	});

	it('rejects a decoded buffer with no frames', async () => {
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([new Float32Array(0)], 48_000));
		await expect(decodeSoundboardSource(wavFile(), ctor)).rejects.toMatchObject({reason: 'empty'});
		expect(state.closed).toBe(1);
	});

	it('rejects a decoded buffer with no channels', async () => {
		const {ctor} = makeFakeContext(async () => decodedBuffer([], 48_000));
		await expect(decodeSoundboardSource(wavFile(), ctor)).rejects.toMatchObject({reason: 'empty'});
	});

	it('rejects a silent file', async () => {
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([new Float32Array(4800)], 48_000));
		await expect(decodeSoundboardSource(wavFile(), ctor)).rejects.toMatchObject({reason: 'silent'});
		expect(state.closed).toBe(1);
	});

	it('rejects anti-phase stereo, which sums to silence in the saved mono clip', async () => {
		const left = new Float32Array([0.5, -0.5, 0.25, -0.25]);
		const right = left.map((v) => -v);
		const {ctor} = makeFakeContext(async () => decodedBuffer([left, right], 48_000));
		await expect(decodeSoundboardSource(wavFile(), ctor)).rejects.toMatchObject({reason: 'silent'});
	});

	it('rejects when no AudioContext constructor exists', async () => {
		await expect(decodeSoundboardSource(wavFile(), null)).rejects.toMatchObject({reason: 'unsupported'});
	});
});
