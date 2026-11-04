// SPDX-License-Identifier: AGPL-3.0-or-later

export const SOUNDBOARD_MAX_SOURCE_BYTES = 10 * 1024 * 1024;

// Peak below roughly -80 dBFS counts as silence.
export const SOUNDBOARD_SILENCE_PEAK = 1e-4;

const SNIFF_BYTES = 32;

export type SoundboardDecodeErrorReason = 'too_large' | 'unsupported' | 'decode' | 'not_audio' | 'empty' | 'silent';

export class SoundboardDecodeError extends Error {
	readonly reason: SoundboardDecodeErrorReason;

	constructor(reason: SoundboardDecodeErrorReason, cause?: unknown) {
		super(`Soundboard decode failed: ${reason}`, {cause});
		this.name = 'SoundboardDecodeError';
		this.reason = reason;
	}
}

export type SoundboardAudioFormat = 'wav' | 'mp3' | 'ogg' | 'flac' | 'm4a' | 'webm';

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
	if (bytes.length < offset + text.length) return false;
	for (let i = 0; i < text.length; i++) {
		if (bytes[offset + i] !== text.charCodeAt(i)) return false;
	}
	return true;
}

function isId3v2(bytes: Uint8Array): boolean {
	if (!ascii(bytes, 0, 'ID3') || bytes.length < 10) return false;
	const major = bytes[3]!;
	if (major < 2 || major > 4 || bytes[4] === 0xff) return false;
	// The tag size is four syncsafe bytes, so the top bit of each must be clear.
	return (bytes[6]! | bytes[7]! | bytes[8]! | bytes[9]!) < 0x80;
}

function isMpegFrameHeader(bytes: Uint8Array): boolean {
	if (bytes.length < 4 || bytes[0] !== 0xff || (bytes[1]! & 0xe0) !== 0xe0) return false;
	const version = (bytes[1]! >> 3) & 0x03;
	const layer = (bytes[1]! >> 1) & 0x03;
	const bitrate = (bytes[2]! >> 4) & 0x0f;
	const sampleRate = (bytes[2]! >> 2) & 0x03;
	return version !== 1 && layer !== 0 && bitrate !== 0x0f && sampleRate !== 3;
}

const MP4_AUDIO_BRANDS = /^(M4[ABP] |mp4[12]|isom|iso[2-6]|dash|3g[p2]\w|qt {2}|F4[AB] )$/;

function isMp4Audio(bytes: Uint8Array): boolean {
	if (!ascii(bytes, 4, 'ftyp') || bytes.length < 12) return false;
	const brand = String.fromCharCode(bytes[8]!, bytes[9]!, bytes[10]!, bytes[11]!);
	return MP4_AUDIO_BRANDS.test(brand);
}

/**
 * Identifies an audio container from its first bytes. Only the leading bytes are inspected, so a
 * file that passes can still fail to decode; the decoder and the server make the final call.
 */
export function sniffAudioFormat(bytes: Uint8Array): SoundboardAudioFormat | null {
	if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) return 'wav';
	if (isId3v2(bytes) || isMpegFrameHeader(bytes)) return 'mp3';
	if (ascii(bytes, 0, 'OggS') && bytes[4] === 0) return 'ogg';
	if (ascii(bytes, 0, 'fLaC')) return 'flac';
	if (isMp4Audio(bytes)) return 'm4a';
	if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
		return 'webm';
	}
	return null;
}

export type SoundboardFileRejection = 'empty' | 'too_large' | 'not_audio';

/**
 * Checks the size and the magic bytes of a chosen file. The size is checked first and only the first
 * few bytes are read, so a file over the cap is never loaded into memory.
 */
export async function checkSoundboardFile(file: Blob): Promise<SoundboardFileRejection | null> {
	if (file.size === 0) return 'empty';
	if (file.size > SOUNDBOARD_MAX_SOURCE_BYTES) return 'too_large';
	let head: Uint8Array;
	try {
		head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
	} catch {
		return 'not_audio';
	}
	return sniffAudioFormat(head) === null ? 'not_audio' : null;
}

export function isSilent(channels: ReadonlyArray<Float32Array>): boolean {
	for (const channel of channels) {
		for (let i = 0; i < channel.length; i++) {
			if (Math.abs(channel[i]!) >= SOUNDBOARD_SILENCE_PEAK) return false;
		}
	}
	return true;
}
