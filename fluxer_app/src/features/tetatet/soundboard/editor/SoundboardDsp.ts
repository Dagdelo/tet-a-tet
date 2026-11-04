// SPDX-License-Identifier: AGPL-3.0-or-later

export const SOUNDBOARD_GAIN_MIN_DB = -12;
export const SOUNDBOARD_GAIN_MAX_DB = 12;
export const SOUNDBOARD_LIMITER_THRESHOLD = 10 ** (-1 / 20);

const LIMITER_LOOKAHEAD_SECONDS = 0.005;
const LIMITER_RELEASE_SECONDS = 0.05;

export function downmixToMono(channels: ReadonlyArray<Float32Array>): Float32Array {
	const first = channels[0];
	if (!first) return new Float32Array(0);
	const length = first.length;
	const out = new Float32Array(length);
	if (channels.length === 1) {
		out.set(first);
		return out;
	}
	for (const channel of channels) {
		for (let i = 0; i < length; i++) {
			out[i] = out[i]! + (channel[i] ?? 0);
		}
	}
	const scale = 1 / channels.length;
	for (let i = 0; i < length; i++) {
		out[i] = out[i]! * scale;
	}
	return out;
}

export function applyGainDb(samples: Float32Array, db: number): Float32Array {
	const clamped = Math.min(SOUNDBOARD_GAIN_MAX_DB, Math.max(SOUNDBOARD_GAIN_MIN_DB, Number.isFinite(db) ? db : 0));
	const factor = 10 ** (clamped / 20);
	const out = new Float32Array(samples.length);
	for (let i = 0; i < samples.length; i++) {
		out[i] = samples[i]! * factor;
	}
	return out;
}

export function limitPeaks(samples: Float32Array, sampleRate: number): Float32Array {
	const length = samples.length;
	const out = new Float32Array(length);
	if (length === 0) return out;
	const threshold = SOUNDBOARD_LIMITER_THRESHOLD;
	const lookahead = Math.round(LIMITER_LOOKAHEAD_SECONDS * sampleRate);
	const releaseStep = 1 - Math.exp(-1 / (LIMITER_RELEASE_SECONDS * sampleRate));

	const need = new Float64Array(length);
	for (let i = 0; i < length; i++) {
		const magnitude = Math.abs(samples[i]!);
		need[i] = magnitude > threshold ? threshold / magnitude : 1;
	}

	// Sliding minimum of need[n..n+lookahead] with a monotonic deque of indexes.
	const deque = new Int32Array(length);
	let head = 0;
	let tail = 0;
	let next = 0;
	let previousGain = 1;
	for (let n = 0; n < length; n++) {
		const windowEnd = Math.min(length - 1, n + lookahead);
		while (next <= windowEnd) {
			while (tail > head && need[deque[tail - 1]!]! >= need[next]!) tail--;
			deque[tail++] = next;
			next++;
		}
		while (deque[head]! < n) head++;
		const target = need[deque[head]!]!;
		const released = previousGain + (1 - previousGain) * releaseStep;
		const gain = Math.min(target, released);
		previousGain = gain;
		const y = samples[n]! * gain;
		out[n] = Math.max(-threshold, Math.min(threshold, y));
	}
	return out;
}
