// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardKvStore} from '../SoundboardKvStore';

type Quota = {count: number | null; version: number; pending: Map<string, number>};
export class InMemorySoundboardKvStore implements SoundboardKvStore {
	private plays = new Map<string, {value: string; expires: number}>();
	private quotas = new Map<string, Quota>();
	private scopes = new Set<string>();
	private windows = new Map<string, {entries: Map<string, number>; expires: number}>();
	private cooldowns = new Map<string, {entry: string; expires: number}>();
	private locks = new Map<string, {token: symbol; expires: number}>();
	private deleting = new Map<string, number>();
	private receipts = new Map<string, number>();
	private retention: string | null = null;
	private releases = new Set<string>();
	private purging = new Set<string>();
	constructor(private readonly now: () => number = Date.now) {}
	async claimPlay(senderId: string, playId: string) {
		const key = `${senderId}:${playId}`;
		const play = this.plays.get(key);
		if (!play || play.expires <= this.now()) {
			this.plays.set(key, {value: 'pending', expires: this.now() + 60000});
			return {state: 'claimed'} as const;
		}
		return play.value === 'pending' ? ({state: 'pending'} as const) : ({state: 'accepted', body: play.value} as const);
	}
	async storeAcceptedPlay(senderId: string, playId: string, body: string) {
		this.plays.set(`${senderId}:${playId}`, {value: body, expires: this.now() + 60000});
	}
	async releasePlay(senderId: string, playId: string) {
		this.plays.delete(`${senderId}:${playId}`);
	}
	async seedQuota(scope: string, count: number) {
		this.scopes.add(scope);
		const quota = this.quotas.get(scope);
		if (quota) quota.count ??= count;
		else this.quotas.set(scope, {count, version: 0, pending: new Map()});
	}
	async reserveQuota(scope: string, limit: number, reservationId: string, nowMs: number) {
		const q = this.quotas.get(scope);
		if (!q || q.count === null) return 'missing' as const;
		if (q.count >= limit) return 'full' as const;
		q.count++;
		q.version++;
		q.pending.set(reservationId, nowMs);
		return 'reserved' as const;
	}
	async commitQuota(scope: string, reservationId: string) {
		let q = this.quotas.get(scope);
		if (!q) {
			q = {count: null, version: 0, pending: new Map()};
			this.quotas.set(scope, q);
		}
		q.pending.delete(reservationId);
		q.version++;
	}
	async releaseQuota(scope: string, reservationId: string | null) {
		const q = this.quotas.get(scope);
		if (q && q.count !== null) {
			q.count = Math.max(0, q.count - 1);
			q.version++;
			if (reservationId !== null) q.pending.delete(reservationId);
		}
	}
	async releaseQuotaOnce(scope: string, soundId: string) {
		const marker = `${scope}|${soundId}`;
		if (this.releases.has(marker)) return;
		this.releases.add(marker);
		await this.releaseQuota(scope, null);
	}
	async clearQuotaRelease(scope: string, soundId: string) {
		this.releases.delete(`${scope}|${soundId}`);
	}
	async markGuildPurging(guildId: string) {
		this.purging.add(guildId);
	}
	async isGuildPurging(guildId: string) {
		return this.purging.has(guildId);
	}
	async getQuota(scope: string) {
		return this.quotas.get(scope)?.count ?? null;
	}
	async getQuotaVersion(scope: string) {
		return this.quotas.get(scope)?.version ?? 0;
	}
	async reconcileQuota(scope: string, liveCount: number, expectedVersion: number, nowMs: number, staleMs: number) {
		let q = this.quotas.get(scope);
		if ((q?.version ?? 0) !== expectedVersion) return 'changed' as const;
		if (q) {
			for (const [id, time] of q.pending) if (time < nowMs - staleMs) q.pending.delete(id);
			if (q.pending.size) return 'busy' as const;
		} else {
			q = {count: 0, version: 0, pending: new Map()};
			this.quotas.set(scope, q);
		}
		q.count = liveCount;
		return 'set' as const;
	}
	async listQuotaScopes() {
		return [...this.scopes];
	}
	private window(key: string, entry: string, nowMs: number, limit: number) {
		let window = this.windows.get(key);
		if (!window || window.expires <= this.now()) {
			window = {entries: new Map(), expires: 0};
			this.windows.set(key, window);
		}
		for (const [id, time] of window.entries) if (time <= nowMs - 60000) window.entries.delete(id);
		if (window.entries.size >= limit)
			return {allowed: false, retryAfterMs: Math.min(...window.entries.values()) + 60000 - nowMs} as const;
		window.entries.set(entry, nowMs);
		window.expires = this.now() + 60000;
		return {allowed: true} as const;
	}
	async checkMemberWindow(userId: string, playId: string, nowMs: number, limit: number) {
		return this.window(`m:${userId}`, playId, nowMs, limit);
	}
	async removeMemberEntry(userId: string, playId: string) {
		this.windows.get(`m:${userId}`)?.entries.delete(playId);
	}
	async checkChannelWindow(channelId: string, entryId: string, nowMs: number, limit: number) {
		return this.window(`c:${channelId}`, entryId, nowMs, limit);
	}
	async removeChannelEntry(channelId: string, entryId: string) {
		this.windows.get(`c:${channelId}`)?.entries.delete(entryId);
	}
	async checkGuildChannelWindows(
		channelId: string,
		senderId: string,
		entryId: string,
		nowMs: number,
		opts: {limit: number; cooldownMs: number},
	) {
		const key = `c:${channelId}`;
		let window = this.windows.get(key);
		if (!window) {
			window = {entries: new Map(), expires: 0};
			this.windows.set(key, window);
		}
		for (const [id, time] of window.entries) if (time <= nowMs - 60000) window.entries.delete(id);
		const cooldownKey = `${channelId}:${senderId}`;
		const cooldown = opts.cooldownMs > 0 ? Math.max(0, (this.cooldowns.get(cooldownKey)?.expires ?? nowMs) - nowMs) : 0;
		const limit = Math.min(opts.limit, 30);
		const channel = window.entries.size >= limit ? Math.min(...window.entries.values()) + 60000 - nowMs : 0;
		if (cooldown > 0 || channel > 0) {
			const reasons: Array<'cooldown' | 'channel'> = [];
			if (cooldown > 0) reasons.push('cooldown');
			if (channel > 0) reasons.push('channel');
			return {
				allowed: false,
				retryAfterMs: Math.max(cooldown, channel),
				limit: channel > cooldown ? limit : 1,
				reasons,
			} as const;
		}
		window.entries.set(entryId, nowMs);
		window.expires = this.now() + 60000;
		if (opts.cooldownMs > 0) this.cooldowns.set(cooldownKey, {entry: entryId, expires: nowMs + opts.cooldownMs});
		return {allowed: true} as const;
	}
	async removeGuildChannelEntries(channelId: string, senderId: string, entryId: string) {
		this.windows.get(`c:${channelId}`)?.entries.delete(entryId);
		const key = `${channelId}:${senderId}`;
		if (this.cooldowns.get(key)?.entry === entryId) this.cooldowns.delete(key);
	}
	async writeReceipts(userIds: Array<string>, soundId: string) {
		for (const id of userIds) this.receipts.set(`${id}:${soundId}`, this.now() + 2592000000);
	}
	async getRetentionDone() {
		return this.retention;
	}
	async setRetentionDone(day: string) {
		this.retention = day;
	}
	async markDeleting(soundId: string, nowMs: number) {
		this.deleting.set(soundId, nowMs);
	}
	async clearDeleting(soundId: string) {
		this.deleting.delete(soundId);
	}
	async listDeletingBefore(cutoffMs: number) {
		return [...this.deleting]
			.filter(([, time]) => time < cutoffMs)
			.sort((a, b) => a[1] - b[1])
			.map(([id]) => id);
	}
	async withLock<T>(
		key: string,
		ttlSeconds: number,
		fn: () => Promise<T>,
	): Promise<{locked: false} | {locked: true; value: T}> {
		const current = this.locks.get(key);
		if (current && current.expires > this.now()) return {locked: false};
		const token = Symbol();
		this.locks.set(key, {token, expires: this.now() + ttlSeconds * 1000});
		try {
			return {locked: true, value: await fn()};
		} finally {
			if (this.locks.get(key)?.token === token) this.locks.delete(key);
		}
	}
}
