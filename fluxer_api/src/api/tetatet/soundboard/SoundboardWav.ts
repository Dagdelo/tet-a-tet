// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	SOUNDBOARD_MAX_DURATION_MS,
	SOUNDBOARD_MAX_SAMPLE_RATE,
	SOUNDBOARD_MIN_DURATION_MS,
	SOUNDBOARD_MIN_SAMPLE_RATE,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

export function parseStrictPcmWav(
	bytes: Uint8Array,
): {ok: true; sampleRate: number; frameCount: number; durationMs: number} | {ok: false; reason: 'format' | 'duration'} {
	const bad = {ok: false, reason: 'format'} as const;
	if (bytes.length < 44) return bad;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const tag = (offset: number, value: string) => [...value].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
	const u16 = (offset: number) => view.getUint16(offset, true);
	const u32 = (offset: number) => view.getUint32(offset, true);
	const rate = u32(24),
		size = u32(40);
	if (
		!tag(0, 'RIFF') ||
		u32(4) + 8 !== bytes.length ||
		!tag(8, 'WAVE') ||
		!tag(12, 'fmt ') ||
		u32(16) !== 16 ||
		!tag(36, 'data') ||
		u16(20) !== 1 ||
		u16(22) !== 1 ||
		rate < SOUNDBOARD_MIN_SAMPLE_RATE ||
		rate > SOUNDBOARD_MAX_SAMPLE_RATE ||
		u32(28) !== rate * 2 ||
		u16(32) !== 2 ||
		u16(34) !== 16 ||
		size % 2 !== 0 ||
		size + 44 !== bytes.length
	)
		return bad;
	const frameCount = size / 2;
	const durationMs = Math.round((frameCount * 1000) / rate);
	if (durationMs < SOUNDBOARD_MIN_DURATION_MS || durationMs > SOUNDBOARD_MAX_DURATION_MS)
		return {ok: false, reason: 'duration'};
	return {ok: true, sampleRate: rate, frameCount, durationMs};
}
