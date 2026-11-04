// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {fetchOne, setCassandraQueryExecutorForTesting, upsertOne} from '@app/api/database/CassandraQueryExecution';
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
