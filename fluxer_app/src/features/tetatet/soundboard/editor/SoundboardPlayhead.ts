// SPDX-License-Identifier: AGPL-3.0-or-later

export const REDUCED_MOTION_STEP_SECONDS = 0.25;

export function computePlayheadSeconds(elapsedSeconds: number, startSeconds: number, endSeconds: number): number {
	const elapsed = Number.isFinite(elapsedSeconds) ? Math.max(0, elapsedSeconds) : 0;
	return Math.min(endSeconds, Math.max(startSeconds, startSeconds + elapsed));
}

export function quantizeSeconds(seconds: number, step: number): number {
	return Math.floor(seconds / step) * step;
}

/** Linear gain to apply on top of a clip rendered at another gain, never pushing its peak past the limiter ceiling. */
export function liveGainRatio(deltaDb: number, clipPeak: number, ceiling: number): number {
	const ratio = 10 ** (deltaDb / 20);
	if (!(clipPeak > 0)) return ratio;
	return Math.min(ratio, ceiling / clipPeak);
}

export function peakOf(samples: Float32Array): number {
	let peak = 0;
	for (let i = 0; i < samples.length; i++) {
		const v = Math.abs(samples[i]!);
		if (v > peak) peak = v;
	}
	return peak;
}

interface PlayheadLoopOptions {
	/** Seconds played since the clip started, read from the AudioContext clock, or null when nothing plays. */
	getElapsed: () => number | null;
	startSeconds: number;
	endSeconds: number;
	onFrame: (playheadSeconds: number | null) => void;
	reducedMotion: boolean;
	requestFrame?: (callback: () => void) => number;
	cancelFrame?: (id: number) => void;
}

/** Drives the playhead with requestAnimationFrame. Returns a function that stops the loop. */
export function startPlayheadLoop(options: PlayheadLoopOptions): () => void {
	const request = options.requestFrame ?? ((cb) => requestAnimationFrame(cb));
	const cancel = options.cancelFrame ?? ((id) => cancelAnimationFrame(id));
	let stopped = false;
	let id: number | null = null;
	const tick = () => {
		id = null;
		if (stopped) return;
		const elapsed = options.getElapsed();
		if (elapsed === null) {
			options.onFrame(null);
		} else {
			const stepped = options.reducedMotion ? quantizeSeconds(elapsed, REDUCED_MOTION_STEP_SECONDS) : elapsed;
			options.onFrame(computePlayheadSeconds(stepped, options.startSeconds, options.endSeconds));
		}
		if (!stopped) id = request(tick);
	};
	id = request(tick);
	return () => {
		stopped = true;
		if (id !== null) cancel(id);
		id = null;
	};
}
