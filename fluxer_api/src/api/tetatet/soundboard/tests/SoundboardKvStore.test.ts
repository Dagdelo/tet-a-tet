// SPDX-License-Identifier: AGPL-3.0-or-later

import type {IKVProvider} from '@pkgs/kv_client/src/IKVProvider';
import {computeHashSlot} from '@pkgs/kv_client/src/KVHashSlots';
import {describe, expect, it, vi} from 'vitest';
import {trendingWindowKeys} from '../SoundboardKeys';
import {RedisSoundboardKvStore, type SoundboardKvStore} from '../SoundboardKvStore';
import {InMemorySoundboardKvStore} from '../testing/InMemorySoundboardKvStore';

export function runSoundboardKvStoreContract(
	makeStore: () => Promise<SoundboardKvStore>,
	options: {injectedExpiry: boolean},
) {
	it('keeps recent plays ordered, capped, age filtered, and removable', async () => {
		const s = await makeStore();
		await s.recordRecentPlay('u', 'x', 3000);
		await s.recordRecentPlay('u', 'x', 1000);
		await s.recordRecentPlay('u', 'y', 4000);
		expect(await s.readRecentPlays('u', 4000)).toEqual([
			{soundId: 'y', lastMs: 4000},
			{soundId: 'x', lastMs: 3000},
		]);
		for (let i = 0; i < 101; i++) await s.recordRecentPlay('cap', String(i), i);
		expect(await s.readRecentPlays('cap', 101)).toHaveLength(100);
		expect((await s.readRecentPlays('cap', 101))[0]).toEqual({soundId: '100', lastMs: 100});
		expect(await s.readRecentPlays('u', 4000 + 2_592_000_000)).toEqual([]);
		await s.recordRecentPlay('age', 'old', 1);
		await s.recordRecentPlay('age', 'new', 2_592_000_002);
		expect(await s.readRecentPlays('age', 2)).toEqual([{soundId: 'new', lastMs: 2_592_000_002}]);
		await s.dropRecentPlays('u');
		expect(await s.readRecentPlays('u', 4000)).toEqual([]);
	});
	it('reads receipts for the correct user and sound and expires them', async () => {
		let now = 1000;
		const clock = options.injectedExpiry ? vi.spyOn(Date, 'now').mockImplementation(() => now) : null;
		try {
			const s = await makeStore();
			await s.writeReceipts(['u1'], 's1');
			expect(await s.hasReceipt('u1', 's1')).toBe(true);
			expect(await s.hasReceipt('u2', 's1')).toBe(false);
			expect(await s.hasReceipt('u1', 's2')).toBe(false);
			if (options.injectedExpiry) {
				now += 30 * 86400000 + 1;
				expect(await s.hasReceipt('u1', 's1')).toBe(false);
			}
		} finally {
			clock?.mockRestore();
		}
	});
	it('aggregates hourly windows, isolates scopes, and keeps the newest timestamp', async () => {
		const s = await makeStore();
		const hour = 3600000;
		await s.recordTrendingPlay('a', '1', 11 * hour - 1);
		await s.recordTrendingPlay('a', '1', 11 * hour);
		expect(await s.readTrending('a', 11 * hour + 1800000)).toEqual([{soundId: '1', count: 2, lastMs: 11 * hour}]);
		expect(await s.readTrending('other', 11 * hour)).toEqual([]);
		for (const scope of ['edge-in', 'edge-out']) await s.recordTrendingPlay(scope, '1', hour);
		expect(await s.readTrending('edge-in', 168 * hour)).toHaveLength(1);
		expect(await s.readTrending('edge-out', 169 * hour)).toEqual([]);
		await s.recordTrendingPlay('order', '1', 2000);
		await s.recordTrendingPlay('order', '1', 1000);
		await s.recordTrendingPlay('order', '2', 9000);
		await s.recordTrendingPlay('order', '2', 10000);
		expect(await s.readTrending('order', 10000)).toEqual(
			expect.arrayContaining([
				{soundId: '1', count: 2, lastMs: 2000},
				{soundId: '2', count: 2, lastMs: 10000},
			]),
		);
	});
	it('caches populated and empty aggregates', async () => {
		const s = await makeStore();
		await s.recordTrendingPlay('cache', '1', 1000);
		await s.readTrending('cache', 1000);
		await s.recordTrendingPlay('cache', '1', 2000);
		expect((await s.readTrending('cache', options.injectedExpiry ? 31000 : 2000))[0].count).toBe(1);
		expect(await s.readTrending('empty', 1000)).toEqual([]);
		await s.recordTrendingPlay('empty', '2', 2000);
		expect(await s.readTrending('empty', options.injectedExpiry ? 31000 : 2000)).toEqual([]);
		if (options.injectedExpiry) {
			expect((await s.readTrending('cache', 62000))[0].count).toBe(2);
			expect(await s.readTrending('empty', 62000)).toHaveLength(1);
		}
	});
	it('keeps external plays newest, capped and age filtered', async () => {
		const s = await makeStore();
		await s.recordExternalPlay('g', 'x', 'u1', 9000);
		await s.recordExternalPlay('g', 'x', 'u2', 10000);
		await s.recordExternalPlay('g', 'x', 'u3', 1000);
		expect(await s.listExternalPlays('g', 10000)).toEqual([{soundId: 'x', lastMs: 10000, senderId: 'u2'}]);
		for (let i = 0; i < 60; i++) await s.recordExternalPlay('cap', String(i), `u${i}`, i);
		const rows = await s.listExternalPlays('cap', 60);
		expect(rows).toHaveLength(50);
		expect(rows[0]).toEqual({soundId: '10', lastMs: 10, senderId: 'u10'});
		const day = 86400000;
		await s.recordExternalPlay('age', 'x', 'u', 0);
		for (let i = 0; i <= 8; i++) await s.recordExternalPlay('age', 'y', 'u', i * day);
		expect((await s.listExternalPlays('age', 8 * day + 1)).map((x) => x.soundId)).toEqual(['y']);
		await s.recordExternalPlay('age', 'y', 'u', 9 * day);
		if (options.injectedExpiry) {
			expect(await s.listExternalPlays('age', 17 * day + 1)).toEqual([]);
			await s.recordTrendingPlay('expiry', 'x', 0);
			expect(await s.readTrending('expiry', 8 * day + 1)).toEqual([]);
		}
	});
	it('creates one epoch and increments revisions atomically', async () => {
		const s = await makeStore();
		expect(await s.getUserRevision('missing')).toEqual({epoch: '', revision: 0});
		expect(await s.bumpUserRevision('u', 'E1')).toEqual({epoch: 'E1', revision: 1});
		expect(await s.bumpUserRevision('u', 'E2')).toEqual({epoch: 'E1', revision: 2});
		expect(await s.bumpUserRevision('u', 'E3')).toEqual({epoch: 'E1', revision: 3});
		expect(await s.getUserRevision('u')).toEqual({epoch: 'E1', revision: 3});
		const results = await Promise.all(Array.from({length: 10}, (_, i) => s.bumpUserRevision('parallel', `E${i}`)));
		expect(new Set(results.map((x) => x.epoch)).size).toBe(1);
		expect(results.map((x) => x.revision).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
		if (s instanceof InMemorySoundboardKvStore) {
			s.deleteUserRevisionForTesting('u');
			expect(await s.bumpUserRevision('u', 'E4')).toEqual({epoch: 'E4', revision: 1});
		}
	});
	it('drops quota scopes and revisions idempotently', async () => {
		const s = await makeStore();
		await s.seedQuota('user:drop', 0);
		await s.reserveQuota('user:drop', 10, 'pending', 1);
		const version = await s.getQuotaVersion('user:drop');
		await s.dropQuotaScope('user:drop');
		expect(await s.getQuota('user:drop')).toBeNull();
		expect(await s.getQuotaVersion('user:drop')).toBe(0);
		expect(await s.listQuotaScopes()).not.toContain('user:drop');
		expect(await s.reconcileQuota('user:drop', 1, version, 2, 100)).toBe('changed');
		await s.dropQuotaScope('user:drop');
		await s.dropQuotaScope('unknown');
		await s.commitQuota('user:drop', 'pending');
		expect(await s.getQuota('user:drop')).toBeNull();
		expect(await s.getQuotaVersion('user:drop')).toBe(1);
		await s.dropQuotaScope('user:drop');
		expect(await s.getQuotaVersion('user:drop')).toBe(0);
		await s.bumpUserRevision('drop', 'epoch');
		await s.dropUserRevision('drop');
		await s.dropUserRevision('drop');
		expect(await s.getUserRevision('drop')).toEqual({epoch: '', revision: 0});
	});
	it('retires a quota scope and its keys', async () => {
		const s = await makeStore();
		await s.seedQuota('def:retire', 3);
		await s.retireQuotaScope('def:retire');
		expect(await s.getQuota('def:retire')).toBeNull();
		expect(await s.listQuotaScopes()).not.toContain('def:retire');
		await s.retireQuotaScope('def:retire');
	});
	it('claims, accepts and releases plays', async () => {
		const s = await makeStore();
		expect(await s.claimPlay('a', 'p')).toEqual({state: 'claimed'});
		expect(await s.claimPlay('a', 'p')).toEqual({state: 'pending'});
		await s.storeAcceptedPlay('a', 'p', 'body');
		expect(await s.claimPlay('a', 'p')).toEqual({state: 'accepted', body: 'body'});
		await s.releasePlay('a', 'p');
		expect(await s.claimPlay('a', 'p')).toEqual({state: 'claimed'});
	});
	it('releases a quota slot once per sound and tracks guild purges', async () => {
		const s = await makeStore();
		await s.seedQuota('guild:1', 3);
		await s.releaseQuotaOnce('guild:1', '10');
		await s.releaseQuotaOnce('guild:1', '10');
		expect(await s.getQuota('guild:1')).toBe(2);
		await s.releaseQuotaOnce('guild:1', '11');
		expect(await s.getQuota('guild:1')).toBe(1);
		await s.clearQuotaRelease('guild:1', '10');
		await s.releaseQuotaOnce('guild:1', '10');
		expect(await s.getQuota('guild:1')).toBe(0);
		expect(await s.isGuildPurging('1')).toBe(false);
		await s.markGuildPurging('1');
		expect(await s.isGuildPurging('1')).toBe(true);
	});
	it('enforces and reconciles the quota ledger', async () => {
		const s = await makeStore();
		expect(await s.reserveQuota('user:q', 100, 'x', 0)).toBe('missing');
		await s.releaseQuota('user:q', null);
		expect(await s.getQuota('user:q')).toBeNull();
		await s.seedQuota('user:q', 0);
		const results = await Promise.all(
			Array.from({length: 101}, (_, i) => s.reserveQuota('user:q', 100, `r${i}`, 1000)),
		);
		expect(results.filter((x) => x === 'reserved')).toHaveLength(100);
		expect(results.filter((x) => x === 'full')).toHaveLength(1);
		expect(await s.getQuotaVersion('user:q')).toBe(100);
		await s.commitQuota('user:q', 'r0');
		expect(await s.getQuota('user:q')).toBe(100);
		await s.releaseQuota('user:q', 'r1');
		expect(await s.getQuota('user:q')).toBe(99);
		expect(await s.getQuotaVersion('user:q')).toBe(102);
		expect(await s.reconcileQuota('user:q', 1, 100, 1001, 100)).toBe('changed');
		expect(await s.reconcileQuota('user:q', 1, 102, 1001, 100)).toBe('busy');
		expect(await s.reconcileQuota('user:q', 1, 102, 1200, 100)).toBe('set');
		expect(await s.getQuota('user:q')).toBe(1);
		const version = await s.getQuotaVersion('user:q');
		await s.reserveQuota('user:q', 100, 'race', 1300);
		expect(await s.reconcileQuota('user:q', 1, version, 1300, 100)).toBe('changed');
		expect(await s.getQuota('user:q')).toBe(2);
		await s.releaseQuota('user:q', 'race');
		await s.releaseQuota('user:q', null);
		await s.releaseQuota('user:q', null);
		expect(await s.getQuota('user:q')).toBe(0);
		expect(await s.reconcileQuota('user:q', 7, await s.getQuotaVersion('user:q'), 1500, 100)).toBe('set');
		expect(await s.getQuota('user:q')).toBe(7);
	});
	it('enforces windows and removes only the requested sender entry', async () => {
		const s = await makeStore();
		for (let i = 0; i < 10; i++) expect(await s.checkMemberWindow('u', `${i}`, 1000 + i, 10)).toEqual({allowed: true});
		expect(await s.checkMemberWindow('u', '10', 2000, 10)).toEqual({allowed: false, retryAfterMs: 59000});
		await s.removeMemberEntry('u', '0');
		await s.removeMemberEntry('u', 'absent');
		expect(await s.checkMemberWindow('u', '10', 2000, 10)).toEqual({allowed: true});
		expect(await s.checkMemberWindow('u', '11', 61002, 10)).toEqual({allowed: true});
		await s.checkChannelWindow('c', 'A:p1', 0, 2);
		await s.checkChannelWindow('c', 'B:p1', 0, 2);
		await s.removeChannelEntry('c', 'A:p1');
		await s.removeChannelEntry('c', 'missing');
		expect(await s.checkChannelWindow('c', 'C:p1', 1, 2)).toEqual({allowed: true});
		expect(await s.checkChannelWindow('c', 'D:p1', 1, 2)).toEqual({allowed: false, retryAfterMs: 59999});
	});
	it('checks cooldowns using absolute time and rolls back only matching entries', async () => {
		const s = await makeStore();
		const opts = {limit: 30, cooldownMs: 3000};
		expect(await s.checkGuildChannelWindows('g', 'a', 'a:1', 0, opts)).toEqual({allowed: true});
		expect(await s.checkGuildChannelWindows('g', 'a', 'a:2', 2999, opts)).toEqual({
			allowed: false,
			retryAfterMs: 1,
			limit: 1,
			reasons: ['cooldown'],
		});
		expect(await s.checkGuildChannelWindows('g', 'b', 'b:1', 2999, opts)).toEqual({allowed: true});
		expect(await s.checkGuildChannelWindows('g', 'a', 'a:2', 3000, opts)).toEqual({allowed: true});
		await s.removeGuildChannelEntries('g', 'a', 'a:1');
		await s.removeGuildChannelEntries('g', 'a', 'absent');
		expect(await s.checkGuildChannelWindows('g', 'a', 'a:3', 3001, opts)).toEqual({
			allowed: false,
			retryAfterMs: 2999,
			limit: 1,
			reasons: ['cooldown'],
		});
		await s.removeGuildChannelEntries('g', 'a', 'a:2');
		expect(await s.checkGuildChannelWindows('g', 'a', 'a:3', 3001, opts)).toEqual({allowed: true});
	});
	it('enforces inclusive channel windows and reports both failures without reserving', async () => {
		const s = await makeStore();
		const zero = {limit: 5, cooldownMs: 0};
		for (let i = 0; i < 5; i++)
			expect(await s.checkGuildChannelWindows('boundary', 'a', `a:${i}`, 0, zero)).toEqual({allowed: true});
		expect(await s.checkGuildChannelWindows('boundary', 'a', 'a:5', 59999, zero)).toEqual({
			allowed: false,
			retryAfterMs: 1,
			limit: 5,
			reasons: ['channel'],
		});
		expect(await s.checkGuildChannelWindows('boundary', 'a', 'a:5', 60000, zero)).toEqual({allowed: true});
		const opts = {limit: 1, cooldownMs: 3000};
		await s.checkGuildChannelWindows('both', 'a', 'a:1', 0, opts);
		expect(await s.checkGuildChannelWindows('both', 'a', 'a:2', 1000, opts)).toEqual({
			allowed: false,
			retryAfterMs: 59000,
			limit: 1,
			reasons: ['cooldown', 'channel'],
		});
		await s.removeGuildChannelEntries('both', 'a', 'a:1');
		expect(await s.checkGuildChannelWindows('both', 'a', 'a:3', 1001, opts)).toEqual({allowed: true});
	});
	it('does not reserve on rejection and does not start a zero cooldown', async () => {
		const s = await makeStore();
		expect(await s.checkGuildChannelWindows('zero', 'a', 'a:1', 0, {limit: 5, cooldownMs: 0})).toEqual({allowed: true});
		expect(await s.checkGuildChannelWindows('zero', 'a', 'a:2', 1, {limit: 5, cooldownMs: 3000})).toEqual({
			allowed: true,
		});
		await s.checkGuildChannelWindows('reject', 'a', 'a:1', 0, {limit: 1, cooldownMs: 120000});
		expect(await s.checkGuildChannelWindows('reject', 'a', 'a:2', 1000, {limit: 1, cooldownMs: 120000})).toEqual({
			allowed: false,
			retryAfterMs: 119000,
			limit: 1,
			reasons: ['cooldown', 'channel'],
		});
		await s.removeGuildChannelEntries('reject', 'a', 'a:1');
		expect(await s.checkGuildChannelWindows('reject', 'b', 'b:1', 1001, {limit: 1, cooldownMs: 3000})).toEqual({
			allowed: true,
		});
		await s.removeGuildChannelEntries('reject', 'b', 'b:1');
		expect(await s.checkGuildChannelWindows('reject', 'a', 'a:3', 1002, {limit: 1, cooldownMs: 3000})).toEqual({
			allowed: true,
		});
	});
	it('caps concurrent guild checks and shares the DM channel window', async () => {
		const s = await makeStore();
		const results = await Promise.all(
			Array.from({length: 35}, (_, i) =>
				s.checkGuildChannelWindows('parallel', `${i % 5}`, `${i}`, 0, {limit: 50, cooldownMs: 0}),
			),
		);
		expect(results.filter((result) => result.allowed)).toHaveLength(30);
		expect(
			results
				.filter((result) => !result.allowed)
				.every((result) => !result.allowed && result.retryAfterMs >= 1 && result.limit === 30),
		).toBe(true);
		await s.checkChannelWindow('shared', 'dm', 0, 2);
		expect(await s.checkGuildChannelWindows('shared', 'a', 'a:1', 1, {limit: 2, cooldownMs: 0})).toEqual({
			allowed: true,
		});
		expect(await s.checkChannelWindow('shared', 'dm2', 1, 2)).toEqual({allowed: false, retryAfterMs: 59999});
	});
	it('excludes lock holders and tracks retention and deletion', async () => {
		const s = await makeStore();
		await s.withLock('lock', 10, async () => {
			expect(await s.withLock('lock', 10, async () => 1)).toEqual({locked: false});
		});
		await s.setRetentionDone('2026-01-01');
		expect(await s.getRetentionDone()).toBe('2026-01-01');
		await Promise.all(['2026-01-01', '2025-12-30', '2025-12-31'].map((day) => s.rewindRetentionDone(day)));
		expect(await s.getRetentionDone()).toBe('2025-12-29');
		await s.rewindRetentionDone('2026-02-01');
		expect(await s.getRetentionDone()).toBe('2025-12-29');
		await s.setRetentionDone('2026-01-01');
		await s.markDeleting('x', 10);
		expect(await s.listDeletingBefore(10)).toEqual([]);
		expect(await s.listDeletingBefore(11)).toEqual(['x']);
		await s.clearDeleting('x');
		expect(await s.listDeletingBefore(11)).toEqual([]);
		await s.writeReceipts(['u'], 's');
	});
	it('lists all 1500 seeded scopes', async () => {
		const s = await makeStore();
		await Promise.all(Array.from({length: 1500}, (_, i) => s.seedQuota(`user:${i}`, 0)));
		expect(await s.listQuotaScopes()).toHaveLength(1500);
	});
}
describe('in-memory soundboard KV contract', () => {
	runSoundboardKvStoreContract(async () => new InMemorySoundboardKvStore(), {injectedExpiry: true});
});
it('puts the entire trending window in one cluster slot', () => {
	const keys = trendingWindowKeys('g:1', 200);
	expect(keys).toHaveLength(170);
	expect(new Set(keys.map(computeHashSlot)).size).toBe(1);
});
describe('Redis quota seeding', () => {
	it('registers the scope before creating the counter', async () => {
		const calls: Array<string> = [];
		const kv = {
			sadd: vi.fn(async () => {
				calls.push('sadd');
				throw new Error('failed');
			}),
			setnx: vi.fn(async () => {
				calls.push('setnx');
				return true;
			}),
		} as unknown as IKVProvider;
		await expect(new RedisSoundboardKvStore(kv).seedQuota('user:1', 0)).rejects.toMatchObject({
			code: 'SOUNDBOARD_UNAVAILABLE',
		});
		expect(calls).toEqual(['sadd']);
	});
});
describe('Redis receipt failure', () => {
	it('returns unavailable when a receipt read fails', async () => {
		const kv = {get: vi.fn().mockRejectedValue(new Error('failed'))} as unknown as IKVProvider;
		await expect(new RedisSoundboardKvStore(kv).hasReceipt('u', 's')).rejects.toMatchObject({
			code: 'SOUNDBOARD_UNAVAILABLE',
			status: 503,
		});
	});
	it('fails closed on pipeline errors', async () => {
		const pipeline = {setex: vi.fn(), exec: vi.fn().mockResolvedValue([[new Error('failed'), null]])};
		const kv = {pipeline: () => pipeline, isClustered: () => false} as unknown as IKVProvider;
		await expect(new RedisSoundboardKvStore(kv).writeReceipts(['u'], 's')).rejects.toMatchObject({
			code: 'SOUNDBOARD_UNAVAILABLE',
		});
	});
	it('groups clustered receipt writes by slot and fails if any batch fails', async () => {
		const batches: Array<Array<string>> = [];
		let fail = false;
		const kv = {
			isClustered: () => true,
			pipeline: () => {
				const batch: Array<string> = [];
				batches.push(batch);
				return {
					setex: (key: string) => batch.push(key),
					exec: async () => batch.map((key) => [fail && key.includes(':b:') ? new Error('failed') : null, 'OK']),
				};
			},
		} as unknown as IKVProvider;
		const store = new RedisSoundboardKvStore(kv);
		await store.writeReceipts(['a', 'b', 'c'], 'sound');
		expect(batches.length).toBeGreaterThan(1);
		expect(batches.flat()).toEqual(
			expect.arrayContaining(['sb:heard:a:sound', 'sb:heard:b:sound', 'sb:heard:c:sound']),
		);
		for (const batch of batches) expect(new Set(batch.map(computeHashSlot)).size).toBe(1);
		fail = true;
		await expect(store.writeReceipts(['a', 'b', 'c'], 'sound')).rejects.toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE'});
	});
});

it('fails closed when dropping quota or revision keys fails', async () => {
	const kv = {
		srem: vi.fn().mockRejectedValue(new Error('failed')),
		del: vi.fn().mockRejectedValue(new Error('failed')),
	} as unknown as IKVProvider;
	const store = new RedisSoundboardKvStore(kv);
	await expect(store.dropQuotaScope('user:1')).rejects.toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE', status: 503});
	await expect(store.dropUserRevision('1')).rejects.toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE', status: 503});
});
