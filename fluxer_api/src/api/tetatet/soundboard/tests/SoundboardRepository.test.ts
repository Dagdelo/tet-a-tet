// SPDX-License-Identifier: AGPL-3.0-or-later
import {setCassandraQueryExecutorForTesting} from '@app/api/database/CassandraQueryExecution';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {SoundboardRepository} from '../SoundboardRepository';
import type {TetatetSoundRow} from '../SoundboardTables';

describe('soundboard repository', () => {
	let executor: InMemoryCassandraQueryExecutor;
	const repo = new SoundboardRepository();
	const row: TetatetSoundRow = {
		sound_id: 1n,
		owner_kind: 'user',
		owner_id: 2n,
		creator_id: 2n,
		name: 'sound',
		emoji: null,
		hash: 'abc',
		size_bytes: 100,
		duration_ms: 100,
		sample_rate: 8000,
		is_default: false,
		state: 'live',
		created_at: new Date('2026-01-01'),
		updated_at: new Date('2026-01-01'),
		deleted_at: null,
		retain_until: null,
		approval: null,
		reviewed_by: null,
		reviewed_at: null,
		review_reason: null,
	};
	beforeEach(() => {
		executor = new InMemoryCassandraQueryExecutor();
		setCassandraQueryExecutorForTesting(executor);
	});
	afterEach(() => setCassandraQueryExecutorForTesting(null));
	it('writes each pair in one logged batch and round trips all tables', async () => {
		const batch = vi.spyOn(executor, 'executeBatch');
		await repo.insertSound(row);
		expect(batch).toHaveBeenCalledTimes(1);
		expect(batch.mock.calls[0][0]).toHaveLength(2);
		expect(batch.mock.calls[0][1]).toBe(true);
		expect(await repo.getSound(1n)).toEqual(row);
		expect(await repo.listByOwner('user', 2n)).toHaveLength(1);
		await repo.updateSound({...row, name: 'updated'});
		expect(batch).toHaveBeenCalledTimes(2);
		expect(batch.mock.calls[1][0]).toHaveLength(2);
		expect((await repo.listByOwner('user', 2n))[0]?.name).toBe('updated');
		const ref = {hash: 'abc', sound_id: 1n, retain_until: null, pending_since: row.created_at};
		await repo.upsertObjectRef(ref);
		expect(await repo.listObjectRefs('abc')).toEqual([ref]);
		await repo.deleteObjectRef('abc', 1n);
		expect(await repo.listObjectRefs('abc')).toEqual([]);
		const retention = {day: '2026-01-01', sound_id: 1n, hash: 'abc', retain_until: row.created_at};
		await repo.upsertRetention(retention);
		expect(await repo.listRetention(retention.day)).toEqual([retention]);
		await repo.deleteRetention(retention.day, 1n);
		expect(await repo.listRetention(retention.day)).toEqual([]);
		await repo.deleteSoundRows(1n, 'user', 2n);
		expect(batch).toHaveBeenCalledTimes(3);
		expect(batch.mock.calls[2][0]).toHaveLength(2);
		expect(await repo.getSound(1n)).toBeNull();
		expect(await repo.listByOwner('user', 2n)).toEqual([]);
	});
	it('separates guild and user ownership and removes guild rows', async () => {
		await repo.insertSound({...row, owner_kind: 'guild'});
		expect(await repo.listByOwner('guild', 2n)).toHaveLength(1);
		expect(await repo.listByOwner('user', 2n)).toEqual([]);
		await repo.deleteSoundRows(1n, 'guild', 2n);
		expect(await repo.getSound(1n)).toBeNull();
		expect(await repo.listByOwner('guild', 2n)).toEqual([]);
	});
	it('reads unique sounds in chunks and normalizes legacy rows', async () => {
		for (let id = 1n; id <= 250n; id++) await repo.insertSound({...row, sound_id: id});
		const ids = Array.from({length: 250}, (_, i) => BigInt(i + 1));
		const execute = executor.executeQuery.bind(executor);
		const query = vi.spyOn(executor, 'executeQuery').mockImplementation(async (request) => {
			const rows = await execute<TetatetSoundRow>(request);
			return rows.map((value) =>
				value.sound_id === 1n
					? {...value, approval: undefined, reviewed_by: undefined, reviewed_at: undefined, review_reason: undefined}
					: value,
			) as never;
		});
		expect(await repo.getSounds([])).toEqual(new Map());
		expect(query).not.toHaveBeenCalled();
		const sounds = await repo.getSounds([...ids, 1n, 2n, 251n, 252n]);
		expect(query).toHaveBeenCalledTimes(3);
		expect(sounds.size).toBe(250);
		expect(sounds.get(1n)).toEqual(await repo.getSound(1n));
		expect(sounds.get(1n)).toMatchObject({approval: null, reviewed_by: null, reviewed_at: null, review_reason: null});
		expect(sounds.has(251n)).toBe(false);
	});
	it('does not write either table when the batch fails', async () => {
		vi.spyOn(executor, 'executeBatch').mockRejectedValue(new Error('batch failed'));
		await expect(repo.insertSound(row)).rejects.toThrow('batch failed');
		expect(await repo.getSound(1n)).toBeNull();
		expect(await repo.listByOwner('user', 2n)).toEqual([]);
	});
});
