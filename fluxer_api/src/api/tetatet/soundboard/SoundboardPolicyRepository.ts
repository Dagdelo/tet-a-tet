// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GuildID, UserID} from '@app/api/BrandedTypes';
import {executeConditional, fetchMany, fetchOne, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import {
	SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MAX_COOLDOWN_SECONDS,
	SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MIN_COOLDOWN_SECONDS,
	SOUNDBOARD_POLICY_DEFAULTS,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardPolicy} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {TetatetSoundboardPolicy, type TetatetSoundboardPolicyRow} from './SoundboardTables';

const query = TetatetSoundboardPolicy.select({where: TetatetSoundboardPolicy.where.eq('guild_id'), limit: 1});
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
function policyFromRow(row: TetatetSoundboardPolicyRow | null): SoundboardPolicy {
	if (!row) return {...SOUNDBOARD_POLICY_DEFAULTS};
	return {
		cooldown_s: clamp(row.cooldown_s, SOUNDBOARD_MIN_COOLDOWN_SECONDS, SOUNDBOARD_MAX_COOLDOWN_SECONDS),
		channel_limit_per_min: clamp(
			row.channel_limit_per_min,
			SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE,
			SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE,
		),
		allow_personal: row.allow_personal,
		allow_external: row.allow_external,
		allow_suggestions: row.allow_suggestions ?? false,
	};
}
export class SoundboardPolicyRepository {
	async getPolicy(guildId: GuildID): Promise<SoundboardPolicy> {
		return policyFromRow(await fetchOne<TetatetSoundboardPolicyRow>(query.bind({guild_id: guildId})));
	}
	async getPolicyForWrite(
		guildId: GuildID,
	): Promise<{policy: SoundboardPolicy; row: TetatetSoundboardPolicyRow | null}> {
		const [row] = await fetchMany<TetatetSoundboardPolicyRow>(query.bind({guild_id: guildId}), undefined, {
			consistency: 'serial',
		});
		return {policy: policyFromRow(row ?? null), row: row ?? null};
	}
	async compareAndSetPolicy(
		guildId: GuildID,
		expected: TetatetSoundboardPolicyRow | null,
		values: SoundboardPolicy,
		updatedBy: UserID,
		now: Date,
	): Promise<boolean> {
		const validated = SoundboardPolicy.parse(values);
		const next = {...validated, updated_by: updatedBy, updated_at: now};
		if (!expected) return executeConditional(TetatetSoundboardPolicy.insertIfNotExists({guild_id: guildId, ...next}));
		const {guild_id: _guildId, ...previous} = expected;
		return executeConditional(
			TetatetSoundboardPolicy.conditionalPatchByPk(
				{guild_id: guildId},
				{
					cooldown_s: Db.set(next.cooldown_s),
					channel_limit_per_min: Db.set(next.channel_limit_per_min),
					allow_personal: Db.set(next.allow_personal),
					allow_external: Db.set(next.allow_external),
					allow_suggestions: Db.set(next.allow_suggestions),
					updated_by: Db.set(next.updated_by),
					updated_at: Db.set(next.updated_at),
				},
				previous,
			),
		);
	}
	async upsertPolicy(guildId: GuildID, values: SoundboardPolicy, updatedBy: UserID | null, now: Date): Promise<void> {
		const validated = SoundboardPolicy.parse(values);
		await upsertOne(
			TetatetSoundboardPolicy.upsertAll({guild_id: guildId, ...validated, updated_by: updatedBy, updated_at: now}),
		);
	}
}
let instance: SoundboardPolicyRepository | null = null;
export function getSoundboardPolicyRepository(): SoundboardPolicyRepository {
	return (instance ??= new SoundboardPolicyRepository());
}
export function setSoundboardPolicyRepositoryForTesting(repo: SoundboardPolicyRepository | null): void {
	instance = repo;
}
