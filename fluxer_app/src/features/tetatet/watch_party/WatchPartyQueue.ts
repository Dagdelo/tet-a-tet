// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	MAX_GEN,
	MAX_QUEUE_ITEMS,
	type QueueItem,
	type QueueMessage,
	type QueueNackReason,
} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {HOST_POLL_MS} from '@app/features/tetatet/watch_party/WatchPartySync';

export const MAX_QUEUE_ITEMS_PER_SENDER = 10;
export const QUEUE_ADD_MIN_MS = 2000;
export const QUEUE_SEND_MIN_MS = 250;
export const QUEUE_RESYNC_MIN_MS = 5000;
// The `queue` for a new (gen, host) normally follows its `state` at once; only ask after this.
export const QUEUE_RESYNC_GRACE_MS = 1000;
export const AUTOPLAY_DELAY_MS = 1500;

export type AddResult = {ok: true} | {ok: false; reason: QueueNackReason};

interface Owner {
	gen: number;
	host: string;
}

// The shared queue. The host edits it; a follower holds the copy from the last accepted
// `queue`. The video that is playing is never in it.
export class WatchPartyQueue {
	items: Array<QueueItem> = [];
	autoplay = false;
	qrev = 0;
	// Who wrote the copy. A qrev only means something together with the host that wrote it.
	private owner: Owner | null = null;
	private mismatchSince: number | null = null;
	private lastResyncAt = Number.NEGATIVE_INFINITY;
	// Host side: per user id, kept for as long as this client hosts.
	private readonly lastAddAt = new Map<string, number>();
	private dirty = false;
	private lastSentAt = Number.NEGATIVE_INFINITY;

	clear(): void {
		this.items = [];
		this.autoplay = false;
		this.qrev = 0;
		this.owner = null;
		this.mismatchSince = null;
		this.dirty = false;
	}

	// Host: the checks of "Adding". `by` is the adder's user id; the host's own adds skip the
	// per-sender limits.
	add(item: QueueItem, playingVideoId: string, now: number, own: boolean): AddResult {
		if (this.items.length >= MAX_QUEUE_ITEMS) return {ok: false, reason: 'full'};
		if (item.videoId === playingVideoId || this.items.some((entry) => entry.videoId === item.videoId)) {
			return {ok: false, reason: 'duplicate'};
		}
		if (!own) {
			const queuedBy = this.items.filter((entry) => entry.by === item.by).length;
			if (queuedBy >= MAX_QUEUE_ITEMS_PER_SENDER) return {ok: false, reason: 'limit'};
			const last = this.lastAddAt.get(item.by);
			if (last !== undefined && now - last < QUEUE_ADD_MIN_MS) return {ok: false, reason: 'rate'};
			this.lastAddAt.set(item.by, now);
		}
		this.items = [...this.items, item];
		this.changed();
		return {ok: true};
	}

	// Host: moves an item by `delta` places. Returns its new index, or null when it can't move.
	move(videoId: string, delta: number): number | null {
		const index = this.indexOf(videoId);
		const target = index + delta;
		if (index < 0 || target < 0 || target >= this.items.length || delta === 0) return null;
		const items = [...this.items];
		const [item] = items.splice(index, 1);
		items.splice(target, 0, item);
		this.items = items;
		this.changed();
		return target;
	}

	// Host: removes an item ("Remove", "Play now"). Returns it, or null.
	take(videoId: string): QueueItem | null {
		const index = this.indexOf(videoId);
		if (index < 0) return null;
		const item = this.items[index];
		this.items = this.items.filter((_, i) => i !== index);
		this.changed();
		return item;
	}

	// Host: the next item for autoplay.
	shift(): QueueItem | null {
		const first = this.items[0];
		return first ? this.take(first.videoId) : null;
	}

	setAutoplay(enabled: boolean): void {
		if (this.autoplay === enabled) return;
		this.autoplay = enabled;
		this.changed();
	}

	// Host: send now, or wait for the rest of the window. `force` skips the window, for
	// a hello reply or the first state of a new host.
	takeSend(now: number, force = false): boolean {
		if (!force && (!this.dirty || now - this.lastSentAt < QUEUE_SEND_MIN_MS)) return false;
		this.dirty = false;
		this.lastSentAt = now;
		return true;
	}

	get hasPendingSend(): boolean {
		return this.dirty;
	}

	message(sid: string, gen: number): QueueMessage {
		return {
			type: 'queue',
			sid,
			gen,
			qrev: this.qrev,
			autoplay: this.autoplay,
			items: this.items.map((item) => ({...item})),
		};
	}

	// Host: forget the per-user counters once this client stops hosting.
	resetLimits(): void {
		this.lastAddAt.clear();
		this.dirty = false;
		this.lastSentAt = Number.NEGATIVE_INFINITY;
	}

	// Becoming host: the copy is ours now, continuing from its qrev.
	adoptAsHost(owner: Owner): void {
		this.owner = owner;
		this.mismatchSince = null;
	}

	// Follower: a `queue` from the current host replaces the copy wholesale.
	accept(message: QueueMessage, host: string): void {
		this.items = message.items.map((item) => ({...item}));
		this.autoplay = message.autoplay;
		this.qrev = message.qrev;
		this.owner = {gen: message.gen, host};
		this.mismatchSince = null;
	}

	// Follower: compares the host's `state` with the copy. A different (gen, host) or qrev
	// makes the copy stale until the next `queue`.
	noteState(gen: number, host: string, qrev: number | undefined, now: number): void {
		const owner = this.owner;
		const matches = owner !== null && owner.gen === gen && owner.host === host && qrev === this.qrev;
		if (matches) this.mismatchSince = null;
		else this.mismatchSince ??= now;
	}

	// Follower: true when it is time to send `hello` for a fresh copy.
	wantsResync(now: number): boolean {
		if (this.mismatchSince === null || now - this.mismatchSince < QUEUE_RESYNC_GRACE_MS) return false;
		if (now - this.lastResyncAt < QUEUE_RESYNC_MIN_MS) return false;
		this.lastResyncAt = now;
		return true;
	}

	includes(videoId: string): boolean {
		return this.indexOf(videoId) >= 0;
	}

	private indexOf(videoId: string): number {
		return this.items.findIndex((item) => item.videoId === videoId);
	}

	private changed(): void {
		// 0 means the queue never changed, so the wrap skips it.
		this.qrev = this.qrev >= MAX_GEN ? 1 : this.qrev + 1;
		this.dirty = true;
	}
}

// A duration counts once two readings at least HOST_POLL_MS apart agree. 0 means the
// metadata isn't loaded; a live stream reports a growing value and never settles.
export class DurationReader {
	private videoId: string | null = null;
	private first: {value: number; at: number} | null = null;
	private fixed: number | null = null;
	private growths = 0;

	read(videoId: string, value: number, now: number): void {
		if (videoId !== this.videoId) {
			this.videoId = videoId;
			this.first = null;
			this.fixed = null;
			this.growths = 0;
		}
		if (!Number.isFinite(value) || value <= 0 || this.growths >= 2) return;
		const first = this.first;
		if (first && value === first.value) {
			if (now - first.at >= HOST_POLL_MS) this.fixed = value;
			return;
		}
		if (first && value > first.value) this.growths += 1;
		this.first = {value, at: now};
		this.fixed = null;
	}

	fixedFor(videoId: string): number | null {
		return videoId === this.videoId && this.growths < 2 ? this.fixed : null;
	}
}

// The wait between the end of a video and the next one.
export class AutoplayTimer {
	private dueAt: number | null = null;

	schedule(now: number): void {
		this.dueAt ??= now + AUTOPLAY_DELAY_MS;
	}

	cancel(): void {
		this.dueAt = null;
	}

	get pending(): boolean {
		return this.dueAt !== null;
	}

	isDue(now: number): boolean {
		return this.dueAt !== null && now >= this.dueAt;
	}
}
