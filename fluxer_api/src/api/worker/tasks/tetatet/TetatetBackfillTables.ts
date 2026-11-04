// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GuildID} from '@app/api/BrandedTypes';
import {fetchOne, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {defineTable} from '@app/api/database/CassandraTableDsl';

interface BackfillRow {
	name: string;
	guild_id: GuildID;
	done_at: Date;
}

const TetatetBackfill = defineTable<BackfillRow, 'name' | 'guild_id', 'name'>({
	name: 'tetatet_backfill',
	columns: ['name', 'guild_id', 'done_at'],
	primaryKey: ['name', 'guild_id'],
	partitionKey: ['name'],
});
const markerQuery = TetatetBackfill.select({
	where: [TetatetBackfill.where.eq('name'), TetatetBackfill.where.eq('guild_id')],
	limit: 1,
});

export function getBackfillMarker(name: string, guildId: GuildID): Promise<BackfillRow | null> {
	return fetchOne(markerQuery.bind({name, guild_id: guildId}));
}

export async function writeBackfillMarker(name: string, guildId: GuildID, doneAt: Date): Promise<void> {
	await upsertOne(TetatetBackfill.upsertAll({name, guild_id: guildId, done_at: doneAt}));
}
