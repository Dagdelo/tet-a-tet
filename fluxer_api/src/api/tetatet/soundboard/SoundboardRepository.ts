// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	BatchBuilder,
	deleteOneOrMany,
	executeConditional,
	fetchMany,
	fetchOne,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import {
	TetatetSound,
	TetatetSoundByOwner,
	type TetatetSoundByOwnerRow,
	TetatetSoundboardAccountSettle,
	type TetatetSoundboardAccountSettleRow,
	TetatetSoundObjectRef,
	type TetatetSoundObjectRefRow,
	TetatetSoundRetention,
	type TetatetSoundRetentionRow,
	type TetatetSoundRow,
} from './SoundboardTables';

const soundQuery = TetatetSound.select({where: TetatetSound.where.eq('sound_id'), limit: 1});
const soundsQuery = TetatetSound.select({where: TetatetSound.where.in('sound_id', 'sound_ids')});
const normalizeSound = (row: TetatetSoundRow): TetatetSoundRow => ({
	...row,
	approval: row.approval ?? null,
	reviewed_by: row.reviewed_by ?? null,
	reviewed_at: row.reviewed_at ?? null,
	review_reason: row.review_reason ?? null,
});
const ownerQuery = TetatetSoundByOwner.select({
	where: [TetatetSoundByOwner.where.eq('owner_kind'), TetatetSoundByOwner.where.eq('owner_id')],
});
const refsQuery = TetatetSoundObjectRef.select({where: TetatetSoundObjectRef.where.eq('hash')});
const retentionQuery = TetatetSoundRetention.select({where: TetatetSoundRetention.where.eq('day')});
const settleOneQuery = TetatetSoundboardAccountSettle.select({
	where: [TetatetSoundboardAccountSettle.where.eq('bucket'), TetatetSoundboardAccountSettle.where.eq('user_id')],
	limit: 1,
});
export class SoundboardRepository {
	async upsertAccountSettle(row: TetatetSoundboardAccountSettleRow): Promise<void> {
		await executeConditional(TetatetSoundboardAccountSettle.insertIfNotExists(row));
	}
	listAccountSettles(limit: number, afterUserId: bigint | null): Promise<Array<TetatetSoundboardAccountSettleRow>> {
		const bucket = TetatetSoundboardAccountSettle.where.eq('bucket');
		return fetchMany(
			afterUserId === null
				? TetatetSoundboardAccountSettle.select({where: bucket, limit}).bind({bucket: 'open'})
				: TetatetSoundboardAccountSettle.select({
						where: [bucket, TetatetSoundboardAccountSettle.where.gt('user_id')],
						limit,
					}).bind({bucket: 'open', user_id: afterUserId}),
		);
	}
	async recordAccountSettleFailure(userId: bigint, message: string): Promise<void> {
		const row = await fetchOne<TetatetSoundboardAccountSettleRow>(
			settleOneQuery.bind({bucket: 'open', user_id: userId}),
		);
		if (row)
			await upsertOne(
				TetatetSoundboardAccountSettle.upsertAll({
					...row,
					attempts: row.attempts + 1,
					last_error: message,
					updated_at: new Date(),
				}),
			);
	}
	async deleteAccountSettle(userId: bigint): Promise<void> {
		await deleteOneOrMany(TetatetSoundboardAccountSettle.deleteByPk({bucket: 'open', user_id: userId}));
	}
	async getSound(soundId: bigint): Promise<TetatetSoundRow | null> {
		const row = await fetchOne<TetatetSoundRow>(soundQuery.bind({sound_id: soundId}));
		return row ? normalizeSound(row) : null;
	}
	async getSounds(ids: Array<bigint>): Promise<Map<bigint, TetatetSoundRow>> {
		const unique = [...new Set(ids)];
		const result = new Map<bigint, TetatetSoundRow>();
		for (let i = 0; i < unique.length; i += 100) {
			const rows = await fetchMany<TetatetSoundRow>(soundsQuery.bind({sound_ids: unique.slice(i, i + 100)}));
			for (const row of rows) result.set(row.sound_id, normalizeSound(row));
		}
		return result;
	}
	async listByOwner(ownerKind: 'user' | 'guild', ownerId: bigint): Promise<Array<TetatetSoundByOwnerRow>> {
		const rows = await fetchMany<TetatetSoundByOwnerRow>(ownerQuery.bind({owner_kind: ownerKind, owner_id: ownerId}));
		return rows.map((row) => ({...row, approval: row.approval ?? null}));
	}
	async insertSound(row: TetatetSoundRow): Promise<void> {
		await this.updateSound(row);
	}
	async updateSound(row: TetatetSoundRow): Promise<void> {
		const owner: TetatetSoundByOwnerRow = {
			owner_kind: row.owner_kind,
			owner_id: row.owner_id,
			sound_id: row.sound_id,
			name: row.name,
			hash: row.hash,
			duration_ms: row.duration_ms,
			is_default: row.is_default,
			state: row.state,
			approval: row.approval,
			deleted_at: row.deleted_at,
		};
		await new BatchBuilder()
			.addPrepared(TetatetSound.upsertAll(row))
			.addPrepared(TetatetSoundByOwner.upsertAll(owner))
			.execute();
	}
	async deleteSoundRows(soundId: bigint, ownerKind: 'user' | 'guild', ownerId: bigint): Promise<void> {
		await new BatchBuilder()
			.addPrepared(TetatetSound.deleteByPk({sound_id: soundId}))
			.addPrepared(TetatetSoundByOwner.deleteByPk({sound_id: soundId, owner_kind: ownerKind, owner_id: ownerId}))
			.execute();
	}
	listObjectRefs(hash: string): Promise<Array<TetatetSoundObjectRefRow>> {
		return fetchMany(refsQuery.bind({hash}));
	}
	async upsertObjectRef(row: TetatetSoundObjectRefRow): Promise<void> {
		await upsertOne(TetatetSoundObjectRef.upsertAll(row));
	}
	async deleteObjectRef(hash: string, soundId: bigint): Promise<void> {
		await deleteOneOrMany(TetatetSoundObjectRef.deleteByPk({hash, sound_id: soundId}));
	}
	async upsertRetention(row: TetatetSoundRetentionRow): Promise<void> {
		await upsertOne(TetatetSoundRetention.upsertAll(row));
	}
	listRetention(day: string): Promise<Array<TetatetSoundRetentionRow>> {
		return fetchMany(retentionQuery.bind({day}));
	}
	async deleteRetention(day: string, soundId: bigint): Promise<void> {
		await deleteOneOrMany(TetatetSoundRetention.deleteByPk({day, sound_id: soundId}));
	}
}
