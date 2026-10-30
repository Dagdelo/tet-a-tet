// SPDX-License-Identifier: AGPL-3.0-or-later

import {MAX_GEN, MAX_QUEUE_ITEMS, type QueueMessage} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {
	AUTOPLAY_DELAY_MS,
	AutoplayTimer,
	DurationReader,
	MAX_QUEUE_ITEMS_PER_SENDER,
	QUEUE_ADD_MIN_MS,
	QUEUE_RESYNC_GRACE_MS,
	QUEUE_RESYNC_MIN_MS,
	QUEUE_SEND_MIN_MS,
	WatchPartyQueue,
} from '@app/features/tetatet/watch_party/WatchPartyQueue';
import {describe, expect, it} from 'vitest';

const PLAYING = 'PPPPPPPPPPP';

function id(i: number): string {
	return `v${String(i).padStart(10, '0')}`;
}

function ids(queue: WatchPartyQueue): Array<string> {
	return queue.items.map((item) => item.videoId);
}

describe('WatchPartyQueue adds', () => {
	it('adds items and bumps qrev', () => {
		const queue = new WatchPartyQueue();
		expect(queue.add({videoId: id(1), by: '7', start: 90}, PLAYING, 0, false)).toEqual({ok: true});
		expect(queue.items).toEqual([{videoId: id(1), by: '7', start: 90}]);
		expect(queue.qrev).toBe(1);
	});

	it('nacks a full queue', () => {
		const queue = new WatchPartyQueue();
		for (let i = 0; i < MAX_QUEUE_ITEMS; i++) queue.add({videoId: id(i), by: String(i)}, PLAYING, 0, true);
		expect(queue.add({videoId: id(99), by: '1'}, PLAYING, 0, true)).toEqual({ok: false, reason: 'full'});
		expect(queue.add({videoId: id(99), by: '1'}, PLAYING, 0, false)).toEqual({ok: false, reason: 'full'});
	});

	it('nacks duplicates of a queued or the playing video', () => {
		const queue = new WatchPartyQueue();
		queue.add({videoId: id(1), by: '7'}, PLAYING, 0, false);
		expect(queue.add({videoId: id(1), by: '8'}, PLAYING, 5000, false)).toEqual({ok: false, reason: 'duplicate'});
		expect(queue.add({videoId: PLAYING, by: '8'}, PLAYING, 5000, false)).toEqual({ok: false, reason: 'duplicate'});
		expect(queue.add({videoId: PLAYING, by: '8'}, PLAYING, 5000, true)).toEqual({ok: false, reason: 'duplicate'});
	});

	it('limits items per user and adds per user, but not for the host', () => {
		const queue = new WatchPartyQueue();
		let now = 0;
		for (let i = 0; i < MAX_QUEUE_ITEMS_PER_SENDER; i++) {
			expect(queue.add({videoId: id(i), by: '7'}, PLAYING, now, false)).toEqual({ok: true});
			now += QUEUE_ADD_MIN_MS;
		}
		expect(queue.add({videoId: id(50), by: '7'}, PLAYING, now, false)).toEqual({ok: false, reason: 'limit'});
		expect(queue.add({videoId: id(51), by: '8'}, PLAYING, now, false)).toEqual({ok: true});
		expect(queue.add({videoId: id(52), by: '8'}, PLAYING, now + 1, false)).toEqual({ok: false, reason: 'rate'});
		expect(queue.add({videoId: id(52), by: '8'}, PLAYING, now + QUEUE_ADD_MIN_MS, false)).toEqual({ok: true});
		for (let i = 0; i < 5; i++)
			expect(queue.add({videoId: id(60 + i), by: '7'}, PLAYING, now, true)).toEqual({ok: true});
	});

	it('does not count a rejected add against the rate limit', () => {
		const queue = new WatchPartyQueue();
		queue.add({videoId: id(1), by: '7'}, PLAYING, 0, false);
		expect(queue.add({videoId: id(1), by: '7'}, PLAYING, 2000, false)).toEqual({ok: false, reason: 'duplicate'});
		expect(queue.add({videoId: id(2), by: '7'}, PLAYING, 2000, false)).toEqual({ok: true});
	});

	it('keeps per-user counters until the limits are reset', () => {
		const queue = new WatchPartyQueue();
		queue.add({videoId: id(1), by: '7'}, PLAYING, 0, false);
		expect(queue.add({videoId: id(2), by: '7'}, PLAYING, 1, false)).toEqual({ok: false, reason: 'rate'});
		queue.resetLimits();
		expect(queue.add({videoId: id(2), by: '7'}, PLAYING, 1, false)).toEqual({ok: true});
	});
});

describe('WatchPartyQueue host edits', () => {
	function filled(): WatchPartyQueue {
		const queue = new WatchPartyQueue();
		for (let i = 1; i <= 4; i++) queue.add({videoId: id(i), by: '1'}, PLAYING, 0, true);
		return queue;
	}

	it('moves items up and down and refuses moves past the ends', () => {
		const queue = filled();
		expect(queue.move(id(3), -1)).toBe(1);
		expect(ids(queue)).toEqual([id(1), id(3), id(2), id(4)]);
		expect(queue.move(id(3), 1)).toBe(2);
		expect(queue.move(id(1), -1)).toBeNull();
		expect(queue.move(id(4), 1)).toBeNull();
		expect(queue.move('nopenopenop', 1)).toBeNull();
	});

	it('removes items and takes the next one for autoplay', () => {
		const queue = filled();
		expect(queue.take(id(2))?.videoId).toBe(id(2));
		expect(queue.take(id(2))).toBeNull();
		expect(queue.shift()?.videoId).toBe(id(1));
		expect(ids(queue)).toEqual([id(3), id(4)]);
	});

	it('bumps qrev on every change and wraps past MAX_GEN to 1', () => {
		const queue = filled();
		const before = queue.qrev;
		queue.move(id(1), 1);
		queue.take(id(1));
		queue.setAutoplay(true);
		queue.setAutoplay(true);
		expect(queue.qrev).toBe(before + 3);
		queue.qrev = MAX_GEN;
		queue.setAutoplay(false);
		expect(queue.qrev).toBe(1);
	});

	it('coalesces sends within QUEUE_SEND_MIN_MS', () => {
		const queue = new WatchPartyQueue();
		queue.add({videoId: id(1), by: '1'}, PLAYING, 0, true);
		expect(queue.takeSend(0)).toBe(true);
		queue.add({videoId: id(2), by: '1'}, PLAYING, 100, true);
		queue.add({videoId: id(3), by: '1'}, PLAYING, 200, true);
		expect(queue.takeSend(200)).toBe(false);
		expect(queue.hasPendingSend).toBe(true);
		expect(queue.takeSend(QUEUE_SEND_MIN_MS)).toBe(true);
		expect(queue.takeSend(QUEUE_SEND_MIN_MS * 4)).toBe(false);
		expect(queue.takeSend(QUEUE_SEND_MIN_MS * 4, true)).toBe(true);
	});
});

describe('WatchPartyQueue copy', () => {
	const message = (gen: number, qrev: number, videoIds: Array<string>): QueueMessage => ({
		type: 'queue',
		sid: 'AAAAAAAAAAAAAAAA',
		gen,
		qrev,
		autoplay: true,
		items: videoIds.map((videoId) => ({videoId, by: '1'})),
	});

	it('replaces the copy wholesale', () => {
		const copy = new WatchPartyQueue();
		copy.accept(message(3, 5, [id(1), id(2)]), 'user_1_a');
		copy.accept(message(3, 6, [id(2)]), 'user_1_a');
		expect(ids(copy)).toEqual([id(2)]);
		expect(copy.autoplay).toBe(true);
		expect(copy.qrev).toBe(6);
	});

	it('asks for a fresh copy after a stale qrev, rate-limited', () => {
		const copy = new WatchPartyQueue();
		copy.accept(message(3, 5, [id(1)]), 'user_1_a');
		copy.noteState(3, 'user_1_a', 5, 0);
		expect(copy.wantsResync(10_000)).toBe(false);
		copy.noteState(3, 'user_1_a', 6, 10_000);
		expect(copy.wantsResync(10_000)).toBe(false);
		expect(copy.wantsResync(10_000 + QUEUE_RESYNC_GRACE_MS)).toBe(true);
		expect(copy.wantsResync(10_000 + QUEUE_RESYNC_GRACE_MS + 1)).toBe(false);
		expect(copy.wantsResync(10_000 + QUEUE_RESYNC_GRACE_MS + QUEUE_RESYNC_MIN_MS)).toBe(true);
		copy.accept(message(3, 6, [id(1)]), 'user_1_a');
		expect(copy.wantsResync(60_000)).toBe(false);
	});

	it('treats an equal qrev from a different gen or host as stale', () => {
		const copy = new WatchPartyQueue();
		copy.accept(message(4, 6, [id(1)]), 'user_2_b');
		copy.noteState(4, 'user_1_a', 6, 0);
		expect(copy.wantsResync(QUEUE_RESYNC_GRACE_MS)).toBe(true);
		copy.accept(message(4, 6, [id(9)]), 'user_1_a');
		expect(ids(copy)).toEqual([id(9)]);
		copy.noteState(5, 'user_1_a', 6, 10_000);
		expect(copy.wantsResync(10_000 + QUEUE_RESYNC_GRACE_MS)).toBe(true);
	});
});

describe('DurationReader', () => {
	it('fixes a duration after two equal readings HOST_POLL_MS apart', () => {
		const reader = new DurationReader();
		reader.read(PLAYING, 212, 0);
		expect(reader.fixedFor(PLAYING)).toBeNull();
		reader.read(PLAYING, 212, 400);
		expect(reader.fixedFor(PLAYING)).toBeNull();
		reader.read(PLAYING, 212, 500);
		expect(reader.fixedFor(PLAYING)).toBe(212);
		expect(reader.fixedFor(id(1))).toBeNull();
	});

	it('never fixes 0 or a growing (live) duration', () => {
		const reader = new DurationReader();
		for (let t = 0; t < 5000; t += 500) reader.read(PLAYING, 0, t);
		expect(reader.fixedFor(PLAYING)).toBeNull();
		const live = new DurationReader();
		for (let t = 0; t < 5000; t += 500) live.read(PLAYING, 1000 + t / 1000, t);
		expect(live.fixedFor(PLAYING)).toBeNull();
		// A live duration that pauses its growth for a moment still never counts.
		live.read(PLAYING, 1005, 6000);
		live.read(PLAYING, 1005, 7000);
		expect(live.fixedFor(PLAYING)).toBeNull();
	});

	it('starts over for a new video', () => {
		const reader = new DurationReader();
		reader.read(PLAYING, 100, 0);
		reader.read(PLAYING, 100, 600);
		reader.read(id(1), 50, 700);
		expect(reader.fixedFor(PLAYING)).toBeNull();
		expect(reader.fixedFor(id(1))).toBeNull();
	});
});

describe('AutoplayTimer', () => {
	it('fires AUTOPLAY_DELAY_MS after the end and can be cancelled', () => {
		const timer = new AutoplayTimer();
		timer.schedule(1000);
		timer.schedule(1200);
		expect(timer.isDue(1000 + AUTOPLAY_DELAY_MS - 1)).toBe(false);
		expect(timer.isDue(1000 + AUTOPLAY_DELAY_MS)).toBe(true);
		timer.cancel();
		expect(timer.pending).toBe(false);
		expect(timer.isDue(1_000_000)).toBe(false);
	});
});
