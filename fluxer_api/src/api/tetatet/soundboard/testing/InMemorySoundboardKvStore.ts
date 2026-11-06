// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	SOUNDBOARD_RECENT_EXTERNAL_LIMIT,
	SOUNDBOARD_RECENT_EXTERNAL_MAX_AGE_MS,
	SOUNDBOARD_RECENT_PLAYS_LIMIT,
	SOUNDBOARD_RECENT_PLAYS_MAX_AGE_MS,
	SOUNDBOARD_RECENT_PLAYS_TTL_SECONDS,
	SOUNDBOARD_TRENDING_BUCKET_MS,
	SOUNDBOARD_TRENDING_CACHE_MS,
	SOUNDBOARD_TRENDING_TTL_SECONDS,
	SOUNDBOARD_TRENDING_WINDOW_BUCKETS,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardKvStore} from '../SoundboardKvStore';

type Quota = {count: number | null; version: number; pending: Map<string, number>};
export class InMemorySoundboardKvStore implements SoundboardKvStore {
	private recents = new Map<string, {values: Map<string, number>; expires: number}>();
	async recordRecentPlay(userId: string, soundId: string, nowMs: number) {
		let data = this.recents.get(userId);
		if (!data || data.expires <= this.now()) data = {values: new Map(), expires: 0};
		data.values.set(soundId, Math.max(data.values.get(soundId) ?? -Infinity, nowMs));
		for (const [id, time] of data.values) if (time < nowMs - SOUNDBOARD_RECENT_PLAYS_MAX_AGE_MS) data.values.delete(id);
		const sorted = [...data.values].sort(([a, at], [b, bt]) => at - bt || a.localeCompare(b));
		for (const [id] of sorted.slice(0, Math.max(0, sorted.length - SOUNDBOARD_RECENT_PLAYS_LIMIT)))
			data.values.delete(id);
		data.expires = this.now() + SOUNDBOARD_RECENT_PLAYS_TTL_SECONDS * 1000;
		this.recents.set(userId, data);
	}
	async readRecentPlays(userId: string, nowMs: number) {
		const data = this.recents.get(userId);
		if (!data || data.expires <= this.now()) return [];
		return [...data.values]
			.filter(([, time]) => time > nowMs - SOUNDBOARD_RECENT_PLAYS_MAX_AGE_MS)
			.sort(([a, at], [b, bt]) => bt - at || b.localeCompare(a))
			.slice(0, SOUNDBOARD_RECENT_PLAYS_LIMIT)
			.map(([soundId, lastMs]) => ({soundId, lastMs}));
	}
	async dropRecentPlays(userId: string) {
		this.recents.delete(userId);
	}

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
	private buckets = new Map<string, {counts: Map<string, number>; expires: number}>();
	private last = new Map<string, {values: Map<string, number>; expires: number}>();
	private aggregates = new Map<string, {counts: Map<string, number>; expires: number}>();
	private external = new Map<string, {values: Map<string, {lastMs: number; senderId: string}>; expires: number}>();
	private revisions = new Map<string, {epoch: string; revision: number}>();
	deleteUserRevisionForTesting(userId: string) {
		this.revisions.delete(userId);
	}
	async recordTrendingPlay(scope: string, soundId: string, nowMs: number) {
		const key = `${scope}|${Math.floor(nowMs / SOUNDBOARD_TRENDING_BUCKET_MS)}`;
		let bucket = this.buckets.get(key);
		if (!bucket || bucket.expires <= nowMs) bucket = {counts: new Map(), expires: 0};
		bucket.counts.set(soundId, (bucket.counts.get(soundId) ?? 0) + 1);
		bucket.expires = nowMs + SOUNDBOARD_TRENDING_TTL_SECONDS * 1000;
		this.buckets.set(key, bucket);
		let last = this.last.get(scope);
		if (!last || last.expires <= nowMs) last = {values: new Map(), expires: 0};
		last.values.set(soundId, Math.max(last.values.get(soundId) ?? -Infinity, nowMs));
		last.expires = nowMs + SOUNDBOARD_TRENDING_TTL_SECONDS * 1000;
		this.last.set(scope, last);
	}
	async readTrending(scope: string, nowMs: number) {
		const hour = Math.floor(nowMs / SOUNDBOARD_TRENDING_BUCKET_MS);
		const key = `${scope}|${hour}`;
		let agg = this.aggregates.get(key);
		if (!agg || agg.expires <= nowMs) {
			const counts = new Map<string, number>();
			for (let i = 0; i < SOUNDBOARD_TRENDING_WINDOW_BUCKETS; i++) {
				const bucket = this.buckets.get(`${scope}|${hour - i}`);
				if (bucket && bucket.expires > nowMs)
					for (const [id, count] of bucket.counts) counts.set(id, (counts.get(id) ?? 0) + count);
			}
			agg = {counts, expires: nowMs + SOUNDBOARD_TRENDING_CACHE_MS};
			this.aggregates.set(key, agg);
		}
		const last = this.last.get(scope);
		return [...agg.counts]
			.sort(([a, ac], [b, bc]) => ac - bc || a.localeCompare(b))
			.map(([soundId, count]) => ({
				soundId,
				count,
				lastMs: last && last.expires > nowMs ? (last.values.get(soundId) ?? 0) : 0,
			}));
	}
	async recordExternalPlay(guildId: string, soundId: string, senderId: string, nowMs: number) {
		let data = this.external.get(guildId);
		if (!data || data.expires <= nowMs) data = {values: new Map(), expires: 0};
		const old = data.values.get(soundId);
		if (!old || old.lastMs <= nowMs) data.values.set(soundId, {lastMs: nowMs, senderId});
		for (const [id, value] of data.values)
			if (value.lastMs < nowMs - SOUNDBOARD_RECENT_EXTERNAL_MAX_AGE_MS) data.values.delete(id);
		const sorted = [...data.values].sort(([a, av], [b, bv]) => av.lastMs - bv.lastMs || a.localeCompare(b));
		for (const [id] of sorted.slice(0, Math.max(0, sorted.length - SOUNDBOARD_RECENT_EXTERNAL_LIMIT)))
			data.values.delete(id);
		data.expires = nowMs + SOUNDBOARD_TRENDING_TTL_SECONDS * 1000;
		this.external.set(guildId, data);
	}
	async listExternalPlays(guildId: string, nowMs: number) {
		const data = this.external.get(guildId);
		if (!data || data.expires <= nowMs) return [];
		return [...data.values]
			.filter(([, v]) => v.lastMs >= nowMs - SOUNDBOARD_RECENT_EXTERNAL_MAX_AGE_MS)
			.sort(([a, av], [b, bv]) => av.lastMs - bv.lastMs || a.localeCompare(b))
			.map(([soundId, v]) => ({soundId, ...v}));
	}
	async bumpUserRevision(userId: string, epochCandidate: string) {
		const value = this.revisions.get(userId) ?? {epoch: epochCandidate, revision: 0};
		value.revision++;
		this.revisions.set(userId, value);
		return {...value};
	}
	async getUserRevision(userId: string) {
		return {...(this.revisions.get(userId) ?? {epoch: '', revision: 0})};
	}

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
	dropQuotaScopeGap: (() => Promise<void>) | null = null;
	async dropQuotaScope(scope: string) {
		this.scopes.delete(scope);
		await this.dropQuotaScopeGap?.();
		this.quotas.delete(scope);
	}
	retireQuotaScopeGap: (() => Promise<void>) | null = null;
	async retireQuotaScope(scope: string) {
		this.quotas.delete(scope);
		await this.retireQuotaScopeGap?.();
		this.scopes.delete(scope);
	}
	async dropUserRevision(userId: string) {
		this.revisions.delete(userId);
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
	async hasReceipt(userId: string, soundId: string) {
		return (this.receipts.get(`${userId}:${soundId}`) ?? 0) > this.now();
	}
	async getRetentionDone() {
		return this.retention;
	}
	async setRetentionDone(day: string) {
		this.retention = day;
	}
	async rewindRetentionDone(day: string) {
		if (this.retention && this.retention >= day)
			this.retention = new Date(Date.parse(`${day}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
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
