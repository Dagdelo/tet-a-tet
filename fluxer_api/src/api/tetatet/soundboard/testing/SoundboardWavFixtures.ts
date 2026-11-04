// SPDX-License-Identifier: AGPL-3.0-or-later

export function makeTestWav({
	sampleRate,
	durationMs,
	amplitude = 0.5,
}: {
	sampleRate: number;
	durationMs: number;
	amplitude?: number;
}): Uint8Array {
	const frames = Math.round((sampleRate * durationMs) / 1000);
	const bytes = new Uint8Array(44 + frames * 2);
	const view = new DataView(bytes.buffer);
	const tag = (offset: number, value: string) => {
		for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
	};
	tag(0, 'RIFF');
	view.setUint32(4, bytes.length - 8, true);
	tag(8, 'WAVE');
	tag(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	tag(36, 'data');
	view.setUint32(40, frames * 2, true);
	for (let i = 0; i < frames; i++)
		view.setInt16(44 + i * 2, Math.round(Math.sin((i * 2 * Math.PI * 440) / sampleRate) * amplitude * 32767), true);
	return bytes;
}
export function wavDurationMs(durationMs: number) {
	return makeTestWav({sampleRate: 48000, durationMs});
}
export function wavWithHeaderSize(size: number) {
	const b = wavDurationMs(100);
	new DataView(b.buffer).setUint32(4, size, true);
	return b;
}
export function wavTruncatedData() {
	return wavDurationMs(100).slice(0, -1);
}
export function wavStereo() {
	const b = wavDurationMs(100);
	new DataView(b.buffer).setUint16(22, 2, true);
	return b;
}
export function wavWithListChunk() {
	const b = wavDurationMs(100);
	b.set(new TextEncoder().encode('LIST'), 36);
	return b;
}
export function polyglotMp3WithRiffPrefix() {
	const b = new Uint8Array(44);
	b.set(new TextEncoder().encode('RIFF'));
	b.set(new TextEncoder().encode('ID3'), 8);
	return b;
}
