// SPDX-License-Identifier: AGPL-3.0-or-later
import {deleteOneOrMany, fetchMany, fetchPage, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {SOUNDBOARD_REFERENCE_SCAN_PAGE_SIZE} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {TetatetSoundSuggestionByUser, type TetatetSoundSuggestionByUserRow} from './SoundboardTables';

export const SUGGESTION_INDEX_WRITE_WINDOW_MS = 600_000;
export const SUGGESTION_INDEX_STALE_AFTER_MS = 900_000;
export const isIndexRowExpired = (row: TetatetSoundSuggestionByUserRow, nowMs: number) =>
	nowMs - row.created_at.getTime() > SUGGESTION_INDEX_STALE_AFTER_MS;
const byUser = TetatetSoundSuggestionByUser.select({where: TetatetSoundSuggestionByUser.where.eq('user_id')});
const users = TetatetSoundSuggestionByUser.select({columns: ['user_id']});
export class SoundboardSuggestionRepository {
	async insertIndex(row: TetatetSoundSuggestionByUserRow) {
		await upsertOne(TetatetSoundSuggestionByUser.upsertAll(row));
	}
	async deleteIndex(userId: bigint, soundId: bigint) {
		await deleteOneOrMany(TetatetSoundSuggestionByUser.deleteByPk({user_id: userId, sound_id: soundId}));
	}
	listIndexForUser(userId: bigint) {
		return fetchMany<TetatetSoundSuggestionByUserRow>(byUser.bind({user_id: userId}));
	}
	async listIndexUserIds(): Promise<Array<bigint>> {
		const ids = new Set<bigint>();
		let pageState: string | null = null;
		do {
			const page: {rows: Array<{user_id: bigint}>; pageState: string | null} = await fetchPage(
				users.bind({}),
				undefined,
				{pageSize: SOUNDBOARD_REFERENCE_SCAN_PAGE_SIZE, pageState},
			);
			for (const row of page.rows) ids.add(row.user_id);
			pageState = page.pageState;
		} while (pageState !== null);
		return [...ids];
	}
}
