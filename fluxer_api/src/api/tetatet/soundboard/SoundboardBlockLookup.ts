// SPDX-License-Identifier: AGPL-3.0-or-later
import {fetchMany} from '@app/api/database/CassandraQueryExecution';
import type {RelationshipRow} from '@app/api/database/types/UserTypes';
import {RelationshipsByTarget} from '@app/api/Tables';
import {RelationshipTypes} from '@fluxer/constants/src/UserConstants';

const query = RelationshipsByTarget.selectCql({where: RelationshipsByTarget.where.eq('target_user_id')});
export async function listUsersBlocking(senderId: string): Promise<Set<string>> {
	const rows = await fetchMany<RelationshipRow>(query, {target_user_id: BigInt(senderId)});
	return new Set(rows.filter((row) => row.type === RelationshipTypes.BLOCKED).map((row) => String(row.source_user_id)));
}
