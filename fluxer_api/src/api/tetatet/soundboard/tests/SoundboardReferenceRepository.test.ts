// SPDX-License-Identifier: AGPL-3.0-or-later
import {setCassandraQueryExecutorForTesting, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {SoundboardReferenceRepository} from '../SoundboardReferenceRepository';
import {TetatetSoundboardUser} from '../SoundboardTables';

describe('soundboard reference repository', () => {
	const repo = new SoundboardReferenceRepository();
	let executor: InMemoryCassandraQueryExecutor;
	const now = new Date();
	const row = (user_id: bigint, sound_id: bigint) => ({user_id, sound_id, guild_id: 3n, created_at: now});
	beforeEach(() => {
		executor = new InMemoryCassandraQueryExecutor();
		setCassandraQueryExecutorForTesting(executor);
	});
	afterEach(() => {
		setCassandraQueryExecutorForTesting(null);
		vi.restoreAllMocks();
	});
	it('batches favorite pairs and round trips blocks', async () => {
		const batch = vi.spyOn(executor, 'executeBatch');
		await repo.insertFavorite(row(1n, 2n));
		expect(batch.mock.calls[0][0]).toHaveLength(2);
		expect(batch.mock.calls[0][1]).toBe(true);
		expect(await repo.getFavorite(1n, 2n)).toEqual(row(1n, 2n));
		expect(await repo.countFavorites(1n)).toBe(1);
		expect(await repo.listFavoritersOfSound(2n, 50)).toEqual({userIds: [1n], more: false});
		const block = {guild_id: 1n, sound_id: 2n, owner_id: 3n, name: 'x', blocked_by: 4n, created_at: now};
		await repo.upsertBlock(block);
		expect(await repo.getBlock(1n, 2n)).toEqual(block);
		expect(await repo.listBlocks(1n)).toEqual([block]);
		await repo.deleteBlock(1n, 2n);
		expect(await repo.listBlocks(1n)).toEqual([]);
		await repo.deleteFavorite(1n, 2n);
		expect(batch.mock.calls[1][0]).toHaveLength(2);
		expect(await repo.getFavorite(1n, 2n)).toBeNull();
		expect(await repo.listFavoritersOfSound(2n, 50)).toEqual({userIds: [], more: false});
	});
	it('does not change either favorite table on failed batches', async () => {
		const batch = vi.spyOn(executor, 'executeBatch').mockRejectedValue(new Error('failed'));
		await expect(repo.insertFavorite(row(1n, 2n))).rejects.toThrow();
		expect(await repo.getFavorite(1n, 2n)).toBeNull();
		expect((await repo.listFavoritersOfSound(2n, 50)).userIds).toEqual([]);
		batch.mockRestore();
		await repo.insertFavorite(row(1n, 2n));
		vi.spyOn(executor, 'executeBatch').mockRejectedValue(new Error('failed'));
		await expect(repo.deleteFavorite(1n, 2n)).rejects.toThrow();
		expect(await repo.getFavorite(1n, 2n)).toEqual(row(1n, 2n));
		expect((await repo.listFavoritersOfSound(2n, 50)).userIds).toEqual([1n]);
	});
	it('keeps legacy pins, migration markers, and versioned scope rows independently', async () => {
		const pins = [{kind: 'personal' as const, id: '123'}, null];
		await upsertOne(
			TetatetSoundboardUser.upsertAll({
				user_id: 1n,
				pins: JSON.stringify(pins),
				pins_migrated_at: null,
				pins_migrated_hash: null,
				volume: null,
				updated_at: now,
			}),
		);
		const original = await repo.getUserSettings(1n);
		expect(original.legacyPins).toEqual(pins);
		await repo.markPinsMigrated(1n, original.legacyPinsHash, now);
		await repo.patchVolume(1n, 20, now);
		expect(await repo.getUserSettings(1n)).toMatchObject({
			legacyPins: pins,
			pinsMigratedHash: original.legacyPinsHash,
			volume: 20,
		});
		const first = await repo.putScopePins(1n, 'dm', pins, 0, now);
		const second = await repo.putScopePins(1n, 'dm', [], first, now);
		expect(second).toBe(first + 1);
		expect(await repo.getScopePins(1n, 'dm')).toMatchObject({slots: [], version: second});
		await repo.deleteScopePins(1n, 'dm');
		expect(await repo.getScopePins(1n, 'dm')).toBeNull();
		await upsertOne(
			TetatetSoundboardUser.upsertAll({
				user_id: 3n,
				pins: 'not json',
				pins_migrated_at: null,
				pins_migrated_hash: null,
				volume: null,
				updated_at: now,
			}),
		);
		const warn = vi.spyOn(sharedTestLogger, 'warn');
		expect((await repo.getUserSettings(3n)).legacyPins).toEqual([]);
		expect(warn).toHaveBeenCalledTimes(1);
	});
	it('scans all pages and deduplicates user and guild IDs', async () => {
		for (let i = 0; i < 1200; i++) await repo.insertFavorite(row(BigInt(i), 1n));
		for (let i = 900; i < 1300; i++) await repo.patchVolume(BigInt(i), 10, now);
		for (let i = 0; i < 700; i++)
			await repo.upsertBlock({
				guild_id: BigInt(i),
				sound_id: 1n,
				owner_id: 1n,
				name: 'x',
				blocked_by: 1n,
				created_at: now,
			});
		expect(new Set(await repo.listReferenceUserIds()).size).toBe(1300);
		expect(new Set(await repo.listBlockGuildIds()).size).toBe(700);
	});
	it('caps favoriters and deletes only one user references', async () => {
		for (let i = 0; i < 60; i++) await repo.insertFavorite(row(BigInt(i), 1n));
		expect((await repo.listFavoritersOfSound(1n, 50)).userIds).toHaveLength(50);
		expect((await repo.listFavoritersOfSound(1n, 50)).more).toBe(true);
		for (let i = 50; i < 60; i++) await repo.deleteFavorite(BigInt(i), 1n);
		expect((await repo.listFavoritersOfSound(1n, 50)).more).toBe(false);
		await repo.insertFavorite(row(1n, 2n));
		await repo.patchVolume(1n, 30, now);
		await repo.patchVolume(2n, 40, now);
		expect(await repo.deleteUserReferences(1n)).toBe(2);
		expect(await repo.listFavorites(1n)).toEqual([]);
		expect((await repo.listFavoritersOfSound(2n, 50)).userIds).toEqual([]);
		expect(await repo.getUserSettings(1n)).toMatchObject({legacyPins: [], volume: 100});
		expect(await repo.countFavorites(2n)).toBe(1);
		expect((await repo.getUserSettings(2n)).volume).toBe(40);
	});
});
