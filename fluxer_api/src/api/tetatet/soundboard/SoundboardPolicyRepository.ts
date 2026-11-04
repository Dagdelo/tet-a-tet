// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GuildID, UserID} from '@app/api/BrandedTypes';
import {fetchOne, upsertOne} from '@app/api/database/CassandraQueryExecution';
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
export class SoundboardPolicyRepository {
	async getPolicy(guildId: GuildID): Promise<SoundboardPolicy> {
		const row = await fetchOne<TetatetSoundboardPolicyRow>(query.bind({guild_id: guildId}));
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
		};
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
