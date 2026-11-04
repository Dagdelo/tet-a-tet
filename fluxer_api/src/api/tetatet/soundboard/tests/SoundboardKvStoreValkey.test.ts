// SPDX-License-Identifier: AGPL-3.0-or-later

import {KVClient} from '@pkgs/kv_client/src/KVClient';
import Redis from 'ioredis';
import {afterAll, beforeEach, describe, expect, it} from 'vitest';
import {quotaReleaseKey} from '../SoundboardKeys';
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
	runSoundboardKvStoreContract(async () => new RedisSoundboardKvStore(client!));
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
