// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	checkSoundboardFile,
	isSilent,
	SOUNDBOARD_MAX_SOURCE_BYTES,
	sniffAudioFormat,
} from '@app/features/tetatet/soundboard/editor/SoundboardFileValidation';
import {describe, expect, it, vi} from 'vitest';

const text = (value: string) => Array.from(value, (c) => c.charCodeAt(0));
const pad = (bytes: Array<number>, length = 32) =>
	Uint8Array.from([...bytes, ...new Array<number>(Math.max(0, length - bytes.length)).fill(0)]);

describe('sniffAudioFormat', () => {
	const cases: Array<[string, Array<number>, string]> = [
		['WAV', [...text('RIFF'), 0, 0, 0, 0, ...text('WAVE'), ...text('fmt ')], 'wav'],
		['MP3 with an ID3v2 tag', [...text('ID3'), 3, 0, 0, 0, 0, 0x10, 0x00], 'mp3'],
		['MP3 frame sync (MPEG1 layer III)', [0xff, 0xfb, 0x90, 0x00], 'mp3'],
		['MP3 frame sync (MPEG2 layer III)', [0xff, 0xf3, 0x90, 0x00], 'mp3'],
		['OGG', [...text('OggS'), 0, 2], 'ogg'],
		['FLAC', text('fLaC'), 'flac'],
		['M4A', [0, 0, 0, 0x20, ...text('ftypM4A '), 0, 0, 0, 0], 'm4a'],
		['MP4 audio (isom)', [0, 0, 0, 0x20, ...text('ftypisom'), 0, 0, 2, 0], 'm4a'],
		['WebM or Matroska', [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42], 'webm'],
	];
	for (const [label, bytes, format] of cases) {
		it(`recognises ${label}`, () => {
			expect(sniffAudioFormat(pad(bytes))).toBe(format);
		});
	}

	const rejected: Array<[string, Uint8Array]> = [
		['plain text', pad(text('hello, this is a text file'))],
		['a renamed .txt that starts like an ID3 tag but is prose', pad(text('ID3 notes: remember the milk'))],
		['RIFF that is a WebP image', pad([...text('RIFF'), 1, 2, 3, 4, ...text('WEBP')])],
		['RIFF that is an AVI video', pad([...text('RIFF'), 1, 2, 3, 4, ...text('AVI ')])],
		['a PNG image', pad([0x89, ...text('PNG'), 0x0d, 0x0a, 0x1a, 0x0a])],
		['a JPEG image', pad([0xff, 0xd8, 0xff, 0xe0])],
		['a PDF', pad(text('%PDF-1.7'))],
		['a ZIP archive', pad([0x50, 0x4b, 3, 4])],
		['a HEIC image (ftyp heic)', pad([0, 0, 0, 0x18, ...text('ftypheic'), 0, 0, 0, 0])],
		['an AVIF image (ftyp avif)', pad([0, 0, 0, 0x18, ...text('ftypavif'), 0, 0, 0, 0])],
		['an Ogg header with a bad version', pad([...text('OggS'), 7])],
		['a 0xFF byte with an invalid MPEG layer', pad([0xff, 0xf1, 0x90, 0])],
		['a frame header with the reserved bitrate', pad([0xff, 0xfb, 0xf0, 0])],
		['an ID3 tag with a non syncsafe size', pad([...text('ID3'), 3, 0, 0, 0xff, 0xff, 0xff, 0xff])],
		['an empty buffer', new Uint8Array(0)],
		['a truncated RIFF header', pad(text('RIFF'), 4)],
	];
	for (const [label, bytes] of rejected) {
		it(`rejects ${label}`, () => {
			expect(sniffAudioFormat(bytes)).toBeNull();
		});
	}

	it('judges a polyglot by its leading bytes only, so a valid header with a script after it still needs decode', () => {
		const polyglot = pad([...text('RIFF'), 0, 0, 0, 0, ...text('WAVE'), ...text('<script>alert(1)</script>')]);
		expect(sniffAudioFormat(polyglot)).toBe('wav');
		const reversed = pad([...text('<script>alert(1)</script>'), ...text('RIFF'), 0, 0, 0, 0, ...text('WAVE')]);
		expect(sniffAudioFormat(reversed)).toBeNull();
	});
});

describe('checkSoundboardFile', () => {
	it('rejects an empty file', async () => {
		expect(await checkSoundboardFile(new Blob([]))).toBe('empty');
	});

	it('rejects a file over the cap without reading any of it', async () => {
		const slice = vi.fn();
		const arrayBuffer = vi.fn();
		const blob = {size: SOUNDBOARD_MAX_SOURCE_BYTES + 1, slice, arrayBuffer} as unknown as Blob;
		expect(await checkSoundboardFile(blob)).toBe('too_large');
		expect(slice).not.toHaveBeenCalled();
		expect(arrayBuffer).not.toHaveBeenCalled();
	});

	it('reads only the leading bytes of an acceptable file', async () => {
		const wav = new Uint8Array(2048);
		wav.set(text('RIFF'), 0);
		wav.set(text('WAVE'), 8);
		const blob = new Blob([wav]);
		const slice = vi.spyOn(blob, 'slice');
		expect(await checkSoundboardFile(blob)).toBeNull();
		expect(slice).toHaveBeenCalledWith(0, 32);
	});

	it('rejects a file whose name or type claims audio but whose bytes are text', async () => {
		const file = new File(['not audio at all'], 'clip.mp3', {type: 'audio/mpeg'});
		expect(await checkSoundboardFile(file)).toBe('not_audio');
	});

	it('rejects a file that cannot be read', async () => {
		const blob = {
			size: 10,
			slice: () => ({arrayBuffer: async () => Promise.reject(new Error('io'))}),
		} as unknown as Blob;
		expect(await checkSoundboardFile(blob)).toBe('not_audio');
	});
});

describe('isSilent', () => {
	it('is true for zeros and near zero noise', () => {
		expect(isSilent([new Float32Array(100), new Float32Array(100).fill(1e-6)])).toBe(true);
	});
	it('is false when any channel carries signal', () => {
		const loud = new Float32Array(100);
		loud[50] = -0.2;
		expect(isSilent([new Float32Array(100), loud])).toBe(false);
	});
	it('is true for no channels', () => {
		expect(isSilent([])).toBe(true);
	});
});
