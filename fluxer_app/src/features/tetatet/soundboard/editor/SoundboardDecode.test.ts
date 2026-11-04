// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/voice/engine/VoiceSharedAudioContext', () => ({resolveAudioContextConstructor: () => null}));

import {
	decodeSoundboardSource,
	SOUNDBOARD_MAX_SOURCE_BYTES,
} from '@app/features/tetatet/soundboard/editor/SoundboardDecode';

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

describe('decodeSoundboardSource', () => {
	it('rejects an 11 MiB file before creating a context', async () => {
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([], 48_000));
		const file = new File([new Uint8Array(11 * 1024 * 1024)], 'big.wav');
		expect(file.size).toBeGreaterThan(SOUNDBOARD_MAX_SOURCE_BYTES);
		await expect(decodeSoundboardSource(file, ctor)).rejects.toMatchObject({reason: 'too_large'});
		expect(state.created).toBe(0);
	});

	it('copies the channels out and closes the context once on success', async () => {
		const left = new Float32Array([0.1, 0.2]);
		const right = new Float32Array([0.3, 0.4]);
		const {state, ctor} = makeFakeContext(async () => decodedBuffer([left, right], 44_100));
		const source = await decodeSoundboardSource(new File([new Uint8Array(8)], 'a.wav'), ctor);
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
		await expect(decodeSoundboardSource(new File([new Uint8Array(8)], 'a.bin'), ctor)).rejects.toMatchObject({
			reason: 'decode',
		});
		expect(state.created).toBe(1);
		expect(state.closed).toBe(1);
	});

	it('rejects when no AudioContext constructor exists', async () => {
		await expect(decodeSoundboardSource(new File([new Uint8Array(8)], 'a.wav'), null)).rejects.toMatchObject({
			reason: 'unsupported',
		});
	});
});
