// SPDX-License-Identifier: AGPL-3.0-or-later

import {PlayerState, type WatchPartyPlayer} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import {isValidRate, isValidVideoId, MAX_POSITION_SECONDS} from '@app/features/tetatet/watch_party/WatchPartyProtocol';

export const HOST_POLL_MS = 500;
export const HEARTBEAT_MS = 5000;
export const HOST_JUMP_THRESHOLD_S = 0.75;
export const FOLLOWER_TICK_MS = 1000;
export const PLAYING_DRIFT_S = 0.9;
export const SEEK_LEAD_S = 0.25;
export const PAUSED_DRIFT_S = 0.6;
export const ECHO_SUPPRESS_MS = 900;
export const STALL_BACKOFF_MS = 5000;
export const STALL_BACKOFF_MAX_MS = 30_000;
const STALL_SEEK_LIMIT = 2;
const STALL_ALLOWANCE_S = 0.5;

export interface Timeline {
	videoId: string;
	playing: boolean;
	position: number;
	rate: number;
	// Local clock time (ms) at which `position` was true.
	anchor: number;
}

export function clampPosition(value: number): number {
	if (!Number.isFinite(value) || value < 0) return 0;
	return Math.min(value, MAX_POSITION_SECONDS);
}

export function expectedPosition(timeline: Timeline, now: number): number {
	if (!timeline.playing) return timeline.position;
	return clampPosition(timeline.position + (timeline.rate * Math.max(0, now - timeline.anchor)) / 1000);
}

export function rebaseTimeline(timeline: Timeline, now: number): Timeline {
	return {...timeline, position: expectedPosition(timeline, now), anchor: now};
}

export interface HostSample {
	timeline: Timeline;
	broadcast: boolean;
	videoChanged: boolean;
	// The player reported ENDED.
	ended: boolean;
}

interface PlayerSample {
	position: number;
	at: number;
	rate: number;
	playing: boolean;
}

function extrapolate(sample: PlayerSample, now: number): number {
	if (!sample.playing) return sample.position;
	return sample.position + (sample.rate * Math.max(0, now - sample.at)) / 1000;
}

export class HostLoop {
	private previous: PlayerSample | null = null;
	private suppressUntil = 0;

	// Call after every command the runtime gives the host's own player.
	command(now: number): void {
		this.suppressUntil = now + ECHO_SUPPRESS_MS;
		this.previous = null;
	}

	reset(): void {
		this.previous = null;
		this.suppressUntil = 0;
	}

	// A new video starts paused, like the state the session broadcasts for it. Loading it
	// would autoplay, and the next sample would then report playback to everyone.
	changeVideo(player: WatchPartyPlayer, videoId: string, startSeconds: number, now: number): void {
		player.cueVideo(videoId, startSeconds);
		this.command(now);
	}

	// Brings the host's player to the timeline: when it attaches, when the page or the box
	// comes back into view, after an autoplay advance or a hold. `canStart` is false while
	// the player is under half visible; then it is only cued and paused.
	syncPlayer(player: WatchPartyPlayer, timeline: Timeline, now: number, canStart: boolean): void {
		const expected = expectedPosition(timeline, now);
		const play = timeline.playing && canStart;
		if (player.getVideoId() !== timeline.videoId) {
			if (play) player.loadVideo(timeline.videoId, expected);
			else player.cueVideo(timeline.videoId, expected);
		} else {
			player.seekTo(expected);
			if (play) player.play();
			else player.pause();
		}
		this.command(now);
	}

	sample(player: WatchPartyPlayer, timeline: Timeline, now: number): HostSample | null {
		if (now < this.suppressUntil) return null;
		const state = player.getPlayerState();
		if (state === PlayerState.BUFFERING || state === PlayerState.UNSTARTED || state === PlayerState.CUED) {
			return null;
		}
		const current = player.getCurrentTime();
		if (!Number.isFinite(current)) return null;
		const reportedRate = player.getPlaybackRate();
		const rate = isValidRate(reportedRate) ? reportedRate : timeline.rate;
		const loadedId = player.getVideoId();
		const videoId = loadedId && isValidVideoId(loadedId) ? loadedId : timeline.videoId;
		const playing = state === PlayerState.PLAYING;
		const ended = state === PlayerState.ENDED;
		const position = clampPosition(current);
		const next: Timeline = {videoId, playing, position, rate, anchor: now};
		const previous = this.previous;
		this.previous = {position, at: now, rate, playing};
		if (videoId !== timeline.videoId) return {timeline: next, broadcast: true, videoChanged: true, ended};
		if (playing !== timeline.playing || rate !== timeline.rate) {
			return {timeline: next, broadcast: true, videoChanged: false, ended};
		}
		const reference = previous ? extrapolate(previous, now) : expectedPosition(timeline, now);
		const jumped = Math.abs(position - reference) > HOST_JUMP_THRESHOLD_S;
		return {timeline: next, broadcast: jumped, videoChanged: false, ended};
	}
}

// resync: run a tick now (a PLAYING event during a hold means pause again).
export type FollowerOutcome = 'detached' | 'pending' | 'resync' | null;

export interface FollowerTickOptions {
	// The host holds everyone for buffering. The timeline is paused at the hold position.
	hold?: boolean;
}

const HOLD_SEEK_TOLERANCE_S = 0.1;

export class FollowerLoop {
	private suppressUntil = 0;
	private seekPending = false;
	private failedSeeks = 0;
	private backoffMs = STALL_BACKOFF_MS;
	private stallUntil = 0;
	private bufferingSince: number | null = null;
	// The player's own position at the last tick that found it in sync, with nothing of ours
	// in flight. A seek into buffered video may fire no state event, so the next tick compares
	// against this to tell a user seek from drift.
	private inSync: (PlayerSample & {state: number}) | null = null;
	// Where we paused the player for a hold, until it plays again. On a slow network the
	// pause can land after the hold ended, and that PAUSED is ours, not the user's.
	private holdPause: number | null = null;

	isSuppressed(now: number): boolean {
		return now < this.suppressUntil;
	}

	get stalledUntil(): number {
		return this.stallUntil;
	}

	private command(now: number): void {
		this.suppressUntil = now + ECHO_SUPPRESS_MS;
		this.inSync = null;
	}

	private resetStall(): void {
		this.seekPending = false;
		this.failedSeeks = 0;
		this.backoffMs = STALL_BACKOFF_MS;
		this.stallUntil = 0;
	}

	reset(): void {
		this.suppressUntil = 0;
		this.bufferingSince = null;
		this.inSync = null;
		this.holdPause = null;
		this.resetStall();
	}

	private ensureVideo(player: WatchPartyPlayer, timeline: Timeline, now: number, start: number): boolean {
		if (player.getVideoId() === timeline.videoId) return false;
		this.holdPause = null;
		if (timeline.playing) player.loadVideo(timeline.videoId, start);
		else player.cueVideo(timeline.videoId, start);
		this.command(now);
		return true;
	}

	// Runs inside the tap handler: nothing here may await, or iOS refuses to play.
	join(player: WatchPartyPlayer, timeline: Timeline, now: number): void {
		this.resetStall();
		this.holdPause = null;
		const expected = expectedPosition(timeline, now);
		if (this.ensureVideo(player, timeline, now, expected)) return;
		player.seekTo(timeline.playing ? expected + SEEK_LEAD_S : expected);
		if (timeline.playing) player.play();
		else player.pause();
		this.command(now);
	}

	pauseForHidden(player: WatchPartyPlayer, now: number): void {
		player.pause();
		this.command(now);
	}

	// A hold starts: pause at its position right away, even while buffering. A paused
	// player keeps loading, which is the point.
	enterHold(player: WatchPartyPlayer, position: number, now: number): void {
		this.resetStall();
		player.pause();
		if (Math.abs(player.getCurrentTime() - position) > HOLD_SEEK_TOLERANCE_S) player.seekTo(position);
		this.holdPause = position;
		this.command(now);
	}

	tick(player: WatchPartyPlayer, timeline: Timeline, now: number, options: FollowerTickOptions = {}): FollowerOutcome {
		const expected = expectedPosition(timeline, now);
		if (this.ensureVideo(player, timeline, now, expected)) {
			this.resetStall();
			return null;
		}
		const state = player.getPlayerState();
		const suppressed = this.isSuppressed(now);
		if (options.hold && (state === PlayerState.PLAYING || (state === PlayerState.BUFFERING && !suppressed))) {
			player.pause();
			if (!suppressed && Math.abs(player.getCurrentTime() - expected) > PAUSED_DRIFT_S) player.seekTo(expected);
			this.holdPause = expected;
			this.command(now);
			return null;
		}
		if (state === PlayerState.BUFFERING) {
			this.inSync = null;
			return null;
		}
		if (player.getPlaybackRate() !== timeline.rate && !suppressed) {
			if (!player.getAvailablePlaybackRates().includes(timeline.rate)) return 'detached';
			player.setPlaybackRate(timeline.rate);
			this.command(now);
			return null;
		}
		const current = player.getCurrentTime();
		const previous = this.inSync;
		this.inSync = null;
		if (previous && !suppressed && state === previous.state) {
			const jumpThreshold = previous.playing ? PLAYING_DRIFT_S : PAUSED_DRIFT_S;
			if (Math.abs(current - extrapolate(previous, now)) > jumpThreshold) return 'detached';
		}
		const drift = current - expected;
		const sample = {position: current, at: now, rate: player.getPlaybackRate(), state};
		if (timeline.playing) {
			const atEnd = state === PlayerState.ENDED && expected >= player.getDuration() - 1;
			if (state !== PlayerState.PLAYING && !atEnd) {
				if (Math.abs(drift) > PLAYING_DRIFT_S) player.seekTo(expected + SEEK_LEAD_S);
				player.play();
				this.command(now);
				return null;
			}
			if (suppressed || atEnd) return null;
			if (this.correct(player, drift, PLAYING_DRIFT_S, expected + SEEK_LEAD_S, now)) {
				this.inSync = {...sample, playing: true};
			}
			return null;
		}
		if (state === PlayerState.PLAYING) {
			player.pause();
			this.command(now);
		} else if (suppressed) {
			return null;
		}
		if (this.correct(player, drift, PAUSED_DRIFT_S, expected, now) && !this.isSuppressed(now)) {
			this.inSync = {...sample, playing: false};
		}
		return null;
	}

	// True when the player is within the threshold and was left alone.
	private correct(player: WatchPartyPlayer, drift: number, threshold: number, target: number, now: number): boolean {
		if (Math.abs(drift) <= threshold) {
			this.resetStall();
			return true;
		}
		if (now < this.stallUntil) return false;
		if (this.seekPending) this.failedSeeks += 1;
		if (this.failedSeeks >= STALL_SEEK_LIMIT) {
			this.stallUntil = now + this.backoffMs;
			this.backoffMs = Math.min(this.backoffMs * 2, STALL_BACKOFF_MAX_MS);
			this.failedSeeks = 0;
			this.seekPending = false;
			return false;
		}
		player.seekTo(target);
		this.seekPending = true;
		this.command(now);
		return false;
	}

	// A state change from the player. Outside the echo window it can only come from the user.
	onPlayerState(
		state: number,
		current: number,
		timeline: Timeline,
		now: number,
		options: FollowerTickOptions = {},
	): FollowerOutcome {
		if (state === PlayerState.BUFFERING) {
			this.bufferingSince ??= now;
			this.inSync = null;
			return null;
		}
		const bufferedFor = this.bufferingSince === null ? 0 : (now - this.bufferingSince) / 1000;
		this.bufferingSince = null;
		// During a hold a stalled player that starts playing is paused again, not detached.
		// Only a seek away from the hold position counts as the user's own.
		if (options.hold && state === PlayerState.PLAYING) return 'resync';
		if (state === PlayerState.PLAYING) this.holdPause = null;
		if (this.isSuppressed(now)) return null;
		const drift = current - expectedPosition(timeline, now);
		// The hold's own pause, landing late. Nobody pressed anything, so catch up.
		if (
			state === PlayerState.PAUSED &&
			this.holdPause !== null &&
			Math.abs(current - this.holdPause) <= PAUSED_DRIFT_S
		) {
			return timeline.playing ? 'resync' : null;
		}
		if (state === PlayerState.PLAYING) {
			if (!timeline.playing) return 'detached';
			if (drift > PLAYING_DRIFT_S) return 'detached';
			// Falling behind by about as long as the player buffered is a stall, not a seek.
			const stallAllowance = bufferedFor > 0 ? bufferedFor * timeline.rate + STALL_ALLOWANCE_S : 0;
			if (drift < -(PLAYING_DRIFT_S + stallAllowance)) return 'detached';
			return null;
		}
		if (state === PlayerState.PAUSED) {
			if (timeline.playing) return 'detached';
			if (Math.abs(drift) > PAUSED_DRIFT_S) return 'detached';
		}
		return null;
	}
}
