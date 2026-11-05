// SPDX-License-Identifier: AGPL-3.0-or-later
import {setCassandraQueryExecutorForTesting} from '@app/api/database/CassandraQueryExecution';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {afterEach, expect, it} from 'vitest';
import {
	isIndexRowExpired,
	SoundboardSuggestionRepository,
	SUGGESTION_INDEX_STALE_AFTER_MS,
} from '../SoundboardSuggestionRepository';

afterEach(() => setCassandraQueryExecutorForTesting(null));
it('stores, scans and deletes suggestion indexes and observes the expiry boundary', async () => {
	setCassandraQueryExecutorForTesting(new InMemoryCassandraQueryExecutor());
	const repo = new SoundboardSuggestionRepository();
	const row = {user_id: 1n, sound_id: 2n, guild_id: 3n, created_at: new Date(1000)};
	await repo.insertIndex(row);
	await repo.insertIndex({...row, sound_id: 4n});
	expect(await repo.listIndexForUser(1n)).toHaveLength(2);
	expect(await repo.listIndexUserIds()).toEqual([1n]);
	expect(isIndexRowExpired(row, 1000 + SUGGESTION_INDEX_STALE_AFTER_MS)).toBe(false);
	expect(isIndexRowExpired(row, 1001 + SUGGESTION_INDEX_STALE_AFTER_MS)).toBe(true);
	await repo.deleteIndex(1n, 2n);
	expect(await repo.listIndexForUser(1n)).toHaveLength(1);
});
