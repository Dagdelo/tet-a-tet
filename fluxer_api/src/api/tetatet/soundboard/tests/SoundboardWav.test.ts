// SPDX-License-Identifier: AGPL-3.0-or-later
import {describe, expect, it} from 'vitest';
import {parseStrictPcmWav} from '../SoundboardWav';
import {
	makeTestWav,
	polyglotMp3WithRiffPrefix,
	wavDurationMs,
	wavStereo,
	wavTruncatedData,
	wavWithHeaderSize,
	wavWithListChunk,
} from '../testing/SoundboardWavFixtures';

describe('strict WAV parser', () => {
	it.each([8000, 44100, 48000])('accepts %i Hz mono PCM', (sampleRate) => {
		expect(parseStrictPcmWav(makeTestWav({sampleRate, durationMs: 1000}))).toEqual({
			ok: true,
			sampleRate,
			frameCount: sampleRate,
			durationMs: 1000,
		});
	});
	it('accepts the maximum duration', () => {
		const wav = wavDurationMs(5200);
		expect(wav.length).toBe(499244);
		expect(parseStrictPcmWav(wav).ok).toBe(true);
	});
	it('rejects malformed layouts and out of range durations', () => {
		for (const wav of [
			polyglotMp3WithRiffPrefix(),
			wavWithHeaderSize(0xffffffff),
			wavTruncatedData(),
			wavWithListChunk(),
			wavStereo(),
		])
			expect(parseStrictPcmWav(wav)).toEqual({ok: false, reason: 'format'});
		for (const ms of [99, 5300]) expect(parseStrictPcmWav(wavDurationMs(ms))).toEqual({ok: false, reason: 'duration'});
	});
});
