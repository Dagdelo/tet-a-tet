// SPDX-License-Identifier: AGPL-3.0-or-later

import {PlayerState} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import {userIdOf} from '@app/features/tetatet/watch_party/WatchPartyProtocol';

export const BUFFER_REPORT_DELAY_MS = 1000;
export const BUFFER_REPORT_MIN_MS = 1000;
export const HOLD_READY_AHEAD_S = 3;
export const HOLD_MIN_MS = 1000;
export const HOLD_MAX_MS = 10_000;
export const HOLD_COOLDOWN_MS = 5000;
export const MAX_HOLDS_PER_MINUTE = 3;
export const HOLD_REPEAT_LIMIT = 2;
export const HOLD_EXCLUDE_MS = 60_000;
const WINDOW_MS = 60_000;

// resume: everyone caught up. timeout: the time ran out, or the host pressed "Continue
// without them" or play; whoever is still waiting is left out. cancel: the host paused,
// seeked or changed the video, and nothing resumes.
export type HoldEnd = 'resume' | 'timeout' | 'cancel';

interface Waiter {
	userId: string;
	since: number;
}

// The host's side of the buffering hold.
export class HoldController {
	enabled = true;
	private readonly waiting = new Map<string, Waiter>();
	private readonly lastReportAt = new Map<string, number>();
	private readonly excludedUntil = new Map<string, number>();
	private starts: Array<number> = [];
	private readonly causedAt = new Map<string, Array<number>>();
	private active: {startedAt: number; position: number} | null = null;
	private lastEndedAt = Number.NEGATIVE_INFINITY;

	get holding(): boolean {
		return this.active !== null;
	}

	get position(): number | null {
		return this.active?.position ?? null;
	}

	get waitingIdentities(): Array<string> {
		return [...this.waiting.keys()];
	}

	isExcluded(identity: string, now: number): boolean {
		const userId = userIdOf(identity);
		return userId !== null && (this.excludedUntil.get(userId) ?? 0) > now;
	}

	// An accepted `buffering` report, or the host's own stall. The caller checked membership,
	// sid and gen. `waiting: false` always counts.
	report(identity: string, waiting: boolean, now: number): boolean {
		if (!waiting) return this.waiting.delete(identity);
		const userId = userIdOf(identity);
		if (userId === null || this.isExcluded(identity, now)) return false;
		const last = this.lastReportAt.get(userId);
		if (last !== undefined && now - last < BUFFER_REPORT_MIN_MS) return false;
		this.lastReportAt.set(userId, now);
		this.waiting.set(identity, {userId, since: now});
		return true;
	}

	remove(identity: string): void {
		this.waiting.delete(identity);
	}

	// A new video: everyone reports again.
	clearWaiting(): void {
		this.waiting.clear();
	}

	canStart(now: number, playing: boolean): boolean {
		this.expireUnused(now);
		if (!playing || this.active || this.waiting.size === 0 || !this.enabled) return false;
		if (now - this.lastEndedAt < HOLD_COOLDOWN_MS) return false;
		this.starts = this.starts.filter((at) => now - at < WINDOW_MS);
		return this.starts.length < MAX_HOLDS_PER_MINUTE;
	}

	start(now: number, position: number): void {
		this.active = {startedAt: now, position};
		this.starts.push(now);
		for (const {userId} of this.waiting.values()) {
			const recent = (this.causedAt.get(userId) ?? []).filter((at) => now - at < WINDOW_MS);
			recent.push(now);
			this.causedAt.set(userId, recent);
		}
	}

	check(now: number): HoldEnd | null {
		const active = this.active;
		if (!active) return null;
		if (now - active.startedAt >= HOLD_MAX_MS) return 'timeout';
		if (this.waiting.size === 0 && now - active.startedAt >= HOLD_MIN_MS) return 'resume';
		return null;
	}

	end(reason: HoldEnd, now: number): void {
		if (!this.active) return;
		if (reason === 'timeout') {
			for (const {userId} of this.waiting.values()) this.excludedUntil.set(userId, now + HOLD_EXCLUDE_MS);
		}
		for (const [userId, times] of this.causedAt) {
			const recent = times.filter((at) => now - at < WINDOW_MS);
			if (recent.length >= HOLD_REPEAT_LIMIT) this.excludedUntil.set(userId, now + HOLD_EXCLUDE_MS);
			if (recent.length === 0) this.causedAt.delete(userId);
			else this.causedAt.set(userId, recent);
		}
		this.active = null;
		this.lastEndedAt = now;
		this.waiting.clear();
	}

	// The host role moved. A new host starts with nothing.
	reset(): void {
		this.waiting.clear();
		this.lastReportAt.clear();
		this.excludedUntil.clear();
		this.starts = [];
		this.causedAt.clear();
		this.active = null;
		this.lastEndedAt = Number.NEGATIVE_INFINITY;
	}

	// A report that couldn't start a hold doesn't stay live.
	private expireUnused(now: number): void {
		if (this.active) return;
		for (const [identity, waiter] of this.waiting) {
			if (now - waiter.since >= HOLD_MAX_MS) this.waiting.delete(identity);
		}
	}
}

export interface BufferSample {
	state: number;
	current: number;
	duration: number;
	loadedFraction: number;
	now: number;
}

export type BufferTransition = 'waiting' | 'ready' | null;

// Turns one player's states into at most one report per transition: `waiting` after a
// stall of BUFFER_REPORT_DELAY_MS while the timeline plays, `ready` once enough is loaded.
export class BufferReporter {
	private bufferingSince: number | null = null;
	private clearSince: number | null = null;
	private lastDuration = 0;
	private growths = 0;
	reported = false;
	reportedAt = 0;

	update(sample: BufferSample, timelinePlaying: boolean): BufferTransition {
		this.trackDuration(sample.duration);
		const buffering = sample.state === PlayerState.BUFFERING;
		if (!this.reported) {
			if (!buffering || !timelinePlaying) {
				this.bufferingSince = null;
				return null;
			}
			this.bufferingSince ??= sample.now;
			if (sample.now - this.bufferingSince < BUFFER_REPORT_DELAY_MS) return null;
			this.reported = true;
			this.reportedAt = sample.now;
			this.clearSince = null;
			return 'waiting';
		}
		if (buffering) {
			this.clearSince = null;
			return null;
		}
		this.clearSince ??= sample.now;
		if (!this.isReady(sample, this.clearSince)) return null;
		this.reported = false;
		this.bufferingSince = null;
		this.clearSince = null;
		return 'ready';
	}

	// Detach, pending, a hidden page or an unmounted panel: withdraw an open report.
	stop(): BufferTransition {
		const wasReported = this.reported;
		this.reset();
		return wasReported ? 'ready' : null;
	}

	// The host cancelled a hold and cleared its list. Nothing is sent; a stall that goes on
	// is reported again once the timeline plays. The live detection stays.
	rearm(): void {
		this.reported = false;
		this.bufferingSince = null;
		this.clearSince = null;
	}

	// A new video. Nothing is sent: the host cleared its list on the gen change.
	reset(): void {
		this.reported = false;
		this.bufferingSince = null;
		this.clearSince = null;
		this.lastDuration = 0;
		this.growths = 0;
	}

	get isLive(): boolean {
		return this.growths >= 2;
	}

	// A heuristic: the API reports one loaded fraction, not buffered ranges, so after a seek
	// it can overstate what is ahead.
	private isReady(sample: BufferSample, clearSince: number): boolean {
		if (this.isLive) return sample.now - clearSince >= BUFFER_REPORT_DELAY_MS;
		if (!(sample.duration > 0)) return false;
		if (sample.loadedFraction >= 1) return true;
		return sample.loadedFraction * sample.duration - sample.current >= HOLD_READY_AHEAD_S;
	}

	private trackDuration(duration: number): void {
		if (!Number.isFinite(duration) || duration <= 0) return;
		if (this.lastDuration > 0 && duration > this.lastDuration) this.growths += 1;
		this.lastDuration = duration;
	}
}
