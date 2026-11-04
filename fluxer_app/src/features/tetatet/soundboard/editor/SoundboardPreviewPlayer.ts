// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardPreviewPlayer} from '@app/features/tetatet/soundboard/editor/SoundboardEditorFlow';

type AudioContextConstructorLike = new () => AudioContext;

const GAIN_TIME_CONSTANT_SECONDS = 0.015;
const STOP_FADE_TIME_CONSTANT_SECONDS = 0.004;
const STOP_FADE_SECONDS = 0.02;

export function createBrowserPreviewPlayer(
	resolveConstructor: () => AudioContextConstructorLike | null,
): SoundboardPreviewPlayer {
	let context: AudioContext | null = null;
	let node: AudioBufferSourceNode | null = null;
	let gainNode: GainNode | null = null;
	let startedAt: number | null = null;
	let clipDuration = 0;
	let finish: (() => void) | null = null;
	let playToken = 0;
	const fading = new Set<() => void>();

	const stop = (fade = true) => {
		playToken++;
		const current = node;
		const gain = gainNode;
		const ctx = context;
		node = null;
		gainNode = null;
		startedAt = null;
		const release = () => {
			fading.delete(release);
			try {
				current?.disconnect();
			} catch {}
			try {
				gain?.disconnect();
			} catch {}
		};
		if (current) {
			current.onended = null;
			try {
				if (fade && ctx && gain) {
					// A short fade avoids a click when the cut lands on a non-zero sample.
					const now = ctx.currentTime;
					gain.gain.setTargetAtTime(0, now, STOP_FADE_TIME_CONSTANT_SECONDS);
					fading.add(release);
					current.onended = release;
					current.stop(now + STOP_FADE_SECONDS);
				} else {
					current.stop();
					release();
				}
			} catch {
				release();
			}
		} else {
			release();
		}
		const resolve = finish;
		finish = null;
		resolve?.();
	};

	return {
		async play(blob) {
			stop();
			const token = playToken;
			const Ctor = resolveConstructor();
			if (!Ctor) throw new Error('AudioContext is unavailable');
			context ??= new Ctor();
			const ctx = context;
			if (ctx.state === 'suspended') await ctx.resume();
			const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
			if (token !== playToken) return;
			await new Promise<void>((resolve) => {
				const source = ctx.createBufferSource();
				const gain = ctx.createGain();
				source.buffer = decoded;
				source.connect(gain);
				gain.connect(ctx.destination);
				source.onended = () => {
					if (node === source) stop(false);
				};
				node = source;
				gainNode = gain;
				finish = resolve;
				clipDuration = decoded.duration;
				startedAt = ctx.currentTime;
				source.start();
			});
		},
		stop: () => stop(),
		setGainRatio(ratio) {
			const ctx = context;
			const gain = gainNode;
			if (!ctx || !gain || !Number.isFinite(ratio)) return;
			gain.gain.setTargetAtTime(Math.max(0, ratio), ctx.currentTime, GAIN_TIME_CONSTANT_SECONDS);
		},
		getElapsedSeconds() {
			if (!context || startedAt === null) return null;
			return Math.min(clipDuration, Math.max(0, context.currentTime - startedAt));
		},
		dispose() {
			stop(false);
			for (const release of [...fading]) release();
			const closing = context;
			context = null;
			if (closing) void closing.close().catch(() => {});
		},
	};
}
