// SPDX-License-Identifier: AGPL-3.0-or-later

import {KVClient} from '@pkgs/kv_client/src/KVClient';
import Redis from 'ioredis';
import {afterAll, beforeEach, describe, expect, it} from 'vitest';
import {
	externalByKey,
	heardKey,
	quotaReleaseKey,
	recentPlaysKey,
	trendingAggregateKey,
	trendingBucketKey,
	trendingLastKey,
	userRevisionKey,
} from '../SoundboardKeys';
import {RedisSoundboardKvStore} from '../SoundboardKvStore';
import {runSoundboardKvStoreContract} from './SoundboardKvStore.test';

const url = process.env.SOUNDBOARD_TEST_VALKEY_URL;
(url ? describe : describe.skip)('Valkey soundboard KV contract', () => {
	const client = url ? new KVClient(url) : null;
	const cleanup = url ? new Redis(url) : null;
	beforeEach(async () => {
		if (cleanup) {
			const keys = await cleanup.keys('sb:*');
			const tagged = await cleanup.keys('{sb:*');
			if (keys.length + tagged.length) await cleanup.del(...keys, ...tagged);
		}
	});
	afterAll(() => {
		client?.close();
		cleanup?.disconnect();
	});
	runSoundboardKvStoreContract(async () => new RedisSoundboardKvStore(client!), {injectedExpiry: false});
	it('sets TTLs, caches empty windows, removes old senders and resets epochs', async () => {
		const s = new RedisSoundboardKvStore(client!);
		await s.recordRecentPlay('u', 's', 1000);
		expect(await cleanup!.ttl(recentPlaysKey('u'))).toBeGreaterThan(2591990);
		expect(await cleanup!.ttl(recentPlaysKey('u'))).toBeLessThanOrEqual(2592000);
		await s.recordRecentPlay('age', 'old', 1);
		await s.recordRecentPlay('age', 'new', 2_592_000_002);
		expect(await cleanup!.zscore(recentPlaysKey('age'), 'old')).toBeNull();
		await s.dropRecentPlays('u');
		expect(await cleanup!.exists(recentPlaysKey('u'))).toBe(0);
		await s.writeReceipts(['u'], 's');
		expect(await cleanup!.ttl(heardKey('u', 's'))).toBeGreaterThan(2591990);
		expect(await cleanup!.ttl(heardKey('u', 's'))).toBeLessThanOrEqual(2592000);
		await s.recordTrendingPlay('ttl', '1', 1000);
		for (const key of [trendingBucketKey('ttl', 0), trendingLastKey('ttl')]) {
			const ttl = await cleanup!.pttl(key);
			expect(ttl).toBeGreaterThanOrEqual(691000000);
			expect(ttl).toBeLessThanOrEqual(691200000);
		}
		await s.readTrending('ttl', 1000);
		expect(await cleanup!.pttl(trendingAggregateKey('ttl', 0))).toBeLessThanOrEqual(60000);
		await s.readTrending('empty', 1000);
		expect(await cleanup!.exists(trendingAggregateKey('empty', 0))).toBe(1);
		for (let i = 0; i < 60; i++) await s.recordExternalPlay('cap', String(i), `u${i}`, i);
		expect(await cleanup!.hget(externalByKey('cap'), '0')).toBeNull();
		const day = 86400000;
		await s.recordExternalPlay('age', 'x', 'u', 0);
		for (let i = 0; i <= 9; i++) await s.recordExternalPlay('age', 'y', 'u', i * day);
		expect(await cleanup!.hget(externalByKey('age'), 'x')).toBeNull();
		await s.bumpUserRevision('u', 'E1');
		await cleanup!.del(userRevisionKey('u'));
		expect(await s.bumpUserRevision('u', 'E4')).toEqual({epoch: 'E4', revision: 1});
	});
	it('keeps a release marker without a TTL, so a deletion retried for weeks releases once', async () => {
		const s = new RedisSoundboardKvStore(client!);
		await s.seedQuota('guild:9', 2);
		await s.releaseQuotaOnce('guild:9', '90');
		expect(await cleanup!.ttl(quotaReleaseKey('guild:9', '90'))).toBe(-1);
		await s.releaseQuotaOnce('guild:9', '90');
		expect(await s.getQuota('guild:9')).toBe(1);
		await s.clearQuotaRelease('guild:9', '90');
		expect(await cleanup!.exists(quotaReleaseKey('guild:9', '90'))).toBe(0);
	});
});
