// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {fetchOne, setCassandraQueryExecutorForTesting, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {defineTable} from '@app/api/database/CassandraTableDsl';
import type {PreparedQuery} from '@app/api/database/CassandraTypes';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {SOUNDBOARD_POLICY_DEFAULTS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {SoundboardPolicyRepository} from '../SoundboardPolicyRepository';
import {TetatetSoundboardPolicy, type TetatetSoundboardPolicyRow} from '../SoundboardTables';

describe('soundboard policy repository', () => {
	const repo = new SoundboardPolicyRepository();
	const guild = createGuildID(1n);
	const other = createGuildID(2n);
	const now = new Date('2026-01-01');
	const read = (id: typeof guild) =>
		fetchOne<TetatetSoundboardPolicyRow>(
			TetatetSoundboardPolicy.select({where: TetatetSoundboardPolicy.where.eq('guild_id'), limit: 1}).bind({
				guild_id: id,
			}),
		);
	beforeEach(() => setCassandraQueryExecutorForTesting(new InMemoryCassandraQueryExecutor()));
	afterEach(() => setCassandraQueryExecutorForTesting(null));
	it('returns defaults, round trips, and clamps stored integers', async () => {
		expect(await repo.getPolicy(guild)).toEqual(SOUNDBOARD_POLICY_DEFAULTS);
		const values = {...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 7, channel_limit_per_min: 5, allow_personal: false};
		await repo.upsertPolicy(guild, values, createUserID(3n), now);
		expect(await repo.getPolicy(guild)).toEqual(values);
		await upsertOne(
			TetatetSoundboardPolicy.upsertAll({
				guild_id: guild,
				...values,
				cooldown_s: 90,
				channel_limit_per_min: 45,
				updated_by: null,
				updated_at: now,
			}),
		);
		expect(await repo.getPolicy(guild)).toEqual({...values, cooldown_s: 60, channel_limit_per_min: 30});
	});
	it('rejects invalid writes without changing or creating a row', async () => {
		await repo.upsertPolicy(guild, SOUNDBOARD_POLICY_DEFAULTS, null, now);
		const saved = await read(guild);
		for (const values of [
			{...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 61},
			{...SOUNDBOARD_POLICY_DEFAULTS, channel_limit_per_min: 0},
			{...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 1.5},
		]) {
			await expect(repo.upsertPolicy(guild, values, null, now)).rejects.toThrow();
			await expect(repo.upsertPolicy(other, values, null, now)).rejects.toThrow();
			expect(await read(guild)).toEqual(saved);
			expect(await read(other)).toBeNull();
		}
	});
});

describe('policy compare and set', () => {
	const repo = new SoundboardPolicyRepository();
	const guild = createGuildID(11n);
	const other = createGuildID(12n);
	const actor = createUserID(13n);
	const now = new Date('2026-01-01');
	beforeEach(() => setCassandraQueryExecutorForTesting(new InMemoryCassandraQueryExecutor()));
	afterEach(() => setCassandraQueryExecutorForTesting(null));
	it('updates a legacy row that lacks allow_suggestions', async () => {
		class PostgresProjectionExecutor extends InMemoryCassandraQueryExecutor {
			override async executeQuery<T>(query: PreparedQuery): Promise<Array<T>> {
				const rows = await super.executeQuery<T>(query);
				if (query.kvMeta?.action === 'select' && query.kvMeta.table.name === 'tetatet_soundboard_policy') {
					for (const row of rows) {
						const policy = row as Record<string, unknown>;
						if (policy.allow_suggestions === null) delete policy.allow_suggestions;
					}
				}
				return rows;
			}
		}
		setCassandraQueryExecutorForTesting(new PostgresProjectionExecutor());
		type LegacyRow = Omit<TetatetSoundboardPolicyRow, 'allow_suggestions'>;
		const legacyTable = defineTable<LegacyRow, 'guild_id'>({
			name: 'tetatet_soundboard_policy',
			columns: [
				'guild_id',
				'cooldown_s',
				'channel_limit_per_min',
				'allow_personal',
				'allow_external',
				'updated_at',
				'updated_by',
			],
			primaryKey: ['guild_id'],
		});
		const {allow_suggestions: _, ...legacyDefaults} = SOUNDBOARD_POLICY_DEFAULTS;
		await upsertOne(legacyTable.upsertAll({...legacyDefaults, guild_id: guild, updated_at: now, updated_by: actor}));
		const snapshot = await repo.getPolicyForWrite(guild);
		expect(snapshot.row).not.toHaveProperty('allow_suggestions');
		expect(snapshot.policy).toEqual(SOUNDBOARD_POLICY_DEFAULTS);
		const next = {...snapshot.policy, allow_suggestions: true};
		expect(await repo.compareAndSetPolicy(guild, snapshot.row, next, actor, now)).toBe(true);
		expect(await repo.getPolicy(guild)).toEqual(next);
	});
	it('reads defaults and raw rows, and compares the entire row', async () => {
		expect(await repo.getPolicyForWrite(guild)).toEqual({policy: SOUNDBOARD_POLICY_DEFAULTS, row: null});
		const next = {...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s: 7};
		expect(await repo.compareAndSetPolicy(guild, null, next, actor, now)).toBe(true);
		expect(await repo.compareAndSetPolicy(guild, null, next, actor, now)).toBe(false);
		const snapshot = await repo.getPolicyForWrite(guild);
		expect(snapshot.policy).toEqual(next);
		expect(snapshot.row).toMatchObject({...next, guild_id: guild, updated_at: now, updated_by: actor});
		const changed = {...next, allow_personal: false};
		expect(await repo.compareAndSetPolicy(guild, snapshot.row, changed, actor, now)).toBe(true);
		expect(await repo.compareAndSetPolicy(guild, snapshot.row, next, actor, now)).toBe(false);
		expect(await repo.getPolicy(guild)).toEqual(changed);
		const stale = await repo.getPolicyForWrite(guild);
		await repo.upsertPolicy(guild, next, null, now);
		expect(await repo.compareAndSetPolicy(guild, stale.row, changed, actor, now)).toBe(false);
		expect(await repo.getPolicy(guild)).toEqual(next);
		await expect(repo.compareAndSetPolicy(other, null, {...next, cooldown_s: 61}, actor, now)).rejects.toThrow();
		await expect(repo.compareAndSetPolicy(guild, stale.row, {...next, cooldown_s: 61}, actor, now)).rejects.toThrow();
		expect(await repo.getPolicyForWrite(other)).toEqual({policy: SOUNDBOARD_POLICY_DEFAULTS, row: null});
		expect(await repo.getPolicy(guild)).toEqual(next);
		await upsertOne(
			TetatetSoundboardPolicy.upsertAll({guild_id: guild, ...next, cooldown_s: 90, updated_at: now, updated_by: null}),
		);
		const clamped = await repo.getPolicyForWrite(guild);
		expect(clamped.policy.cooldown_s).toBe(60);
		expect(clamped.row?.cooldown_s).toBe(90);
	});
});
