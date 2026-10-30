// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	BUFFER_REPORT_DELAY_MS,
	BUFFER_REPORT_MIN_MS,
	BufferReporter,
	type BufferSample,
	HOLD_COOLDOWN_MS,
	HOLD_EXCLUDE_MS,
	HOLD_MAX_MS,
	HOLD_MIN_MS,
	HoldController,
} from '@app/features/tetatet/watch_party/WatchPartyHold';
import {PlayerState} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import {describe, expect, it} from 'vitest';

const B = 'user_2_b';
const C = 'user_3_c';

function sample(overrides: Partial<BufferSample>): BufferSample {
	return {state: PlayerState.PLAYING, current: 10, duration: 600, loadedFraction: 0.5, now: 0, ...overrides};
}

describe('BufferReporter', () => {
	it('reports a stall only after BUFFER_REPORT_DELAY_MS while the timeline plays', () => {
		const reporter = new BufferReporter();
		const buffering = (now: number) => sample({state: PlayerState.BUFFERING, now});
		expect(reporter.update(buffering(0), true)).toBeNull();
		expect(reporter.update(buffering(BUFFER_REPORT_DELAY_MS - 1), true)).toBeNull();
		expect(reporter.update(buffering(BUFFER_REPORT_DELAY_MS), true)).toBe('waiting');
		expect(reporter.update(buffering(BUFFER_REPORT_DELAY_MS + 500), true)).toBeNull();
	});

	it('never reports a short stall, or a stall while the timeline is paused', () => {
		const reporter = new BufferReporter();
		reporter.update(sample({state: PlayerState.BUFFERING, now: 0}), true);
		reporter.update(sample({now: 500}), true);
		expect(reporter.update(sample({state: PlayerState.BUFFERING, now: 1200}), true)).toBeNull();
		const paused = new BufferReporter();
		paused.update(sample({state: PlayerState.BUFFERING, now: 0}), false);
		expect(paused.update(sample({state: PlayerState.BUFFERING, now: 5000}), false)).toBeNull();
	});

	it('reports ready once enough is loaded past the current time', () => {
		const reporter = new BufferReporter();
		reporter.update(sample({state: PlayerState.BUFFERING, now: 0}), true);
		reporter.update(sample({state: PlayerState.BUFFERING, now: 1000}), true);
		const loaded = (fraction: number, now: number) =>
			sample({state: PlayerState.PAUSED, current: 100, duration: 1000, loadedFraction: fraction, now});
		expect(reporter.update(loaded(0.102, 1100), false)).toBeNull();
		expect(reporter.update(loaded(0.103, 1200), false)).toBe('ready');
		expect(reporter.reported).toBe(false);
	});

	it('counts a fully loaded video as ready and duration 0 as not ready', () => {
		const reporter = new BufferReporter();
		reporter.update(sample({state: PlayerState.BUFFERING, now: 0}), true);
		reporter.update(sample({state: PlayerState.BUFFERING, now: 1000}), true);
		expect(reporter.update(sample({state: PlayerState.PAUSED, duration: 0, loadedFraction: 1, now: 1100}), false)).toBe(
			null,
		);
		expect(reporter.update(sample({state: PlayerState.PAUSED, loadedFraction: 1, now: 1200}), false)).toBe('ready');
	});

	it('uses time out of BUFFERING for a live stream', () => {
		const reporter = new BufferReporter();
		for (let t = 0; t <= 1500; t += 500) {
			reporter.update(sample({state: PlayerState.BUFFERING, duration: 5000 + t, loadedFraction: 0, now: t}), true);
		}
		expect(reporter.isLive).toBe(true);
		expect(reporter.reported).toBe(true);
		const clear = (now: number) => sample({state: PlayerState.PAUSED, duration: 5000 + now, loadedFraction: 0, now});
		expect(reporter.update(clear(2000), false)).toBeNull();
		expect(reporter.update(clear(2000 + BUFFER_REPORT_DELAY_MS), false)).toBe('ready');
	});

	it('withdraws an open report on stop, and says nothing otherwise', () => {
		const reporter = new BufferReporter();
		expect(reporter.stop()).toBeNull();
		reporter.update(sample({state: PlayerState.BUFFERING, now: 0}), true);
		reporter.update(sample({state: PlayerState.BUFFERING, now: 1000}), true);
		expect(reporter.stop()).toBe('ready');
		expect(reporter.stop()).toBeNull();
	});
});

describe('HoldController', () => {
	function waitingFor(identity: string, now: number): HoldController {
		const hold = new HoldController();
		hold.report(identity, true, now);
		return hold;
	}

	it('starts only when every condition holds', () => {
		const hold = new HoldController();
		expect(hold.canStart(0, true)).toBe(false);
		hold.report(B, true, 0);
		expect(hold.canStart(0, false)).toBe(false);
		hold.enabled = false;
		expect(hold.canStart(0, true)).toBe(false);
		hold.enabled = true;
		expect(hold.canStart(0, true)).toBe(true);
		hold.start(0, 42);
		expect(hold.canStart(0, true)).toBe(false);
		expect(hold.position).toBe(42);
	});

	it('resumes once nobody waits and the hold lasted HOLD_MIN_MS', () => {
		const hold = waitingFor(B, 0);
		hold.start(0, 42);
		hold.report(B, false, 200);
		expect(hold.check(HOLD_MIN_MS - 1)).toBeNull();
		expect(hold.check(HOLD_MIN_MS)).toBe('resume');
	});

	it('times out at HOLD_MAX_MS and leaves the waiter out for HOLD_EXCLUDE_MS', () => {
		const hold = waitingFor(B, 0);
		hold.start(0, 42);
		expect(hold.check(HOLD_MAX_MS - 1)).toBeNull();
		expect(hold.check(HOLD_MAX_MS)).toBe('timeout');
		hold.end('timeout', HOLD_MAX_MS);
		expect(hold.waitingIdentities).toEqual([]);
		expect(hold.isExcluded(B, HOLD_MAX_MS + 1)).toBe(true);
		expect(hold.report(B, true, HOLD_MAX_MS + 30_000)).toBe(false);
		expect(hold.isExcluded(B, HOLD_MAX_MS + HOLD_EXCLUDE_MS)).toBe(false);
	});

	// One short hold for a different user each time, so the repeat limit stays out of it.
	function holdOnce(hold: HoldController, user: string, at: number): void {
		hold.report(user, true, at);
		hold.start(at, 0);
		hold.report(user, false, at);
		hold.end('resume', at + HOLD_MIN_MS);
	}

	it('waits HOLD_COOLDOWN_MS after a hold ends', () => {
		const hold = new HoldController();
		holdOnce(hold, 'user_10_x', 0);
		hold.report('user_11_x', true, HOLD_MIN_MS);
		expect(hold.canStart(HOLD_MIN_MS + HOLD_COOLDOWN_MS - 1, true)).toBe(false);
		expect(hold.canStart(HOLD_MIN_MS + HOLD_COOLDOWN_MS, true)).toBe(true);
	});

	it('starts at most MAX_HOLDS_PER_MINUTE holds in 60 s', () => {
		const hold = new HoldController();
		holdOnce(hold, 'user_10_x', 0);
		holdOnce(hold, 'user_11_x', 6000);
		holdOnce(hold, 'user_12_x', 12_000);
		hold.report('user_13_x', true, 50_000);
		expect(hold.canStart(50_000, true)).toBe(false);
		hold.report('user_13_x', true, 59_999);
		expect(hold.canStart(59_999, true)).toBe(false);
		expect(hold.canStart(60_000, true)).toBe(true);
	});

	it('leaves out a member that caused HOLD_REPEAT_LIMIT holds in a minute', () => {
		const hold = new HoldController();
		hold.report(B, true, 0);
		hold.start(0, 0);
		hold.report(B, false, 1000);
		hold.end('resume', 1000);
		expect(hold.isExcluded(B, 1001)).toBe(false);
		hold.report(B, true, 7000);
		hold.start(7000, 0);
		hold.report(B, false, 8000);
		hold.end('resume', 8000);
		expect(hold.isExcluded(B, 8001)).toBe(true);
		expect(hold.isExcluded(C, 8001)).toBe(false);
	});

	it('rate-limits waiting: true per user and always takes waiting: false', () => {
		const hold = new HoldController();
		expect(hold.report(B, true, 0)).toBe(true);
		expect(hold.report(B, false, 10)).toBe(true);
		expect(hold.report('user_2_other', true, BUFFER_REPORT_MIN_MS - 1)).toBe(false);
		expect(hold.report(B, true, BUFFER_REPORT_MIN_MS)).toBe(true);
	});

	it('expires a report that could not start a hold', () => {
		const hold = new HoldController();
		hold.enabled = false;
		hold.report(B, true, 0);
		hold.enabled = true;
		expect(hold.canStart(HOLD_MAX_MS - 1, true)).toBe(true);
		expect(hold.canStart(HOLD_MAX_MS, true)).toBe(false);
	});

	it('cannot be started by an old report once an exclusion ends', () => {
		const hold = waitingFor(B, 0);
		hold.start(0, 0);
		hold.end('timeout', HOLD_MAX_MS);
		const later = HOLD_MAX_MS + HOLD_EXCLUDE_MS + 1;
		expect(hold.isExcluded(B, later)).toBe(false);
		expect(hold.canStart(later, true)).toBe(false);
	});

	it('clears waiters on a new video and when a hold ends, and drops a leaving waiter', () => {
		const hold = waitingFor(B, 0);
		hold.report(C, true, 0);
		hold.clearWaiting();
		expect(hold.waitingIdentities).toEqual([]);
		hold.report(B, true, 2000);
		hold.remove(B);
		expect(hold.waitingIdentities).toEqual([]);
		hold.report(C, true, 4000);
		hold.start(4000, 0);
		hold.end('cancel', 4100);
		expect(hold.waitingIdentities).toEqual([]);
		expect(hold.isExcluded(C, 4200)).toBe(false);
	});

	it('forgets everything on reset', () => {
		const hold = waitingFor(B, 0);
		hold.start(0, 0);
		hold.end('timeout', HOLD_MAX_MS);
		hold.reset();
		expect(hold.isExcluded(B, HOLD_MAX_MS + 1)).toBe(false);
		expect(hold.holding).toBe(false);
	});

	it('does not oscillate: a player stalling every 2 s for two minutes', () => {
		const hold = new HoldController();
		const reporter = new BufferReporter();
		const starts: Array<number> = [];
		for (let now = 0; now <= 120_000; now += 100) {
			const holding = hold.holding;
			// The player stalls for 1.2 s out of every 2 s while it plays; during a hold it is
			// paused and loads.
			const stalled = !holding && now % 2000 < 1200;
			let state: number = stalled ? PlayerState.BUFFERING : PlayerState.PLAYING;
			if (holding) state = PlayerState.PAUSED;
			const transition = reporter.update(sample({state, loadedFraction: 1, now}), !holding);
			if (transition) hold.report(B, transition === 'waiting', now);
			const end = hold.check(now);
			if (end) hold.end(end, now);
			else if (hold.canStart(now, true)) {
				hold.start(now, 0);
				starts.push(now);
			}
		}
		for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(5000);
		for (const at of starts) {
			expect(starts.filter((other) => other >= at && other < at + 60_000).length).toBeLessThanOrEqual(3);
		}
		expect(starts.length).toBeGreaterThan(0);
	});
});
