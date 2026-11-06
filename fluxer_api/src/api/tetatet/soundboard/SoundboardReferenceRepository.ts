// SPDX-License-Identifier: AGPL-3.0-or-later
import {createHash} from 'node:crypto';
import {
	BatchBuilder,
	deleteOneOrMany,
	fetchMany,
	fetchOne,
	fetchPage,
	upsertOne,
} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import {Logger} from '@app/api/Logger';
import {
	SOUNDBOARD_DEFAULT_VOLUME,
	SOUNDBOARD_MAX_PINS,
	SOUNDBOARD_REFERENCE_SCAN_PAGE_SIZE,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardSoundRef} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {z} from 'zod';
import {
	TetatetSoundBlock,
	type TetatetSoundBlockRow,
	TetatetSoundboardScopePins,
	type TetatetSoundboardScopePinsRow,
	TetatetSoundboardUser,
	type TetatetSoundboardUserRow,
	TetatetSoundFavorite,
	TetatetSoundFavoriteBySound,
	type TetatetSoundFavoriteBySoundRow,
	type TetatetSoundFavoriteRow,
} from './SoundboardTables';

const favorites = TetatetSoundFavorite.select({where: TetatetSoundFavorite.where.eq('user_id')});
const favorite = TetatetSoundFavorite.select({
	where: [TetatetSoundFavorite.where.eq('user_id'), TetatetSoundFavorite.where.eq('sound_id')],
	limit: 1,
});
const settings = TetatetSoundboardUser.select({where: TetatetSoundboardUser.where.eq('user_id'), limit: 1});
const blocks = TetatetSoundBlock.select({where: TetatetSoundBlock.where.eq('guild_id')});
const block = TetatetSoundBlock.select({
	where: [TetatetSoundBlock.where.eq('guild_id'), TetatetSoundBlock.where.eq('sound_id')],
	limit: 1,
});
const favoriteUsers = TetatetSoundFavorite.select({columns: ['user_id']});
const settingsUsers = TetatetSoundboardUser.select({columns: ['user_id']});
const scopePins = TetatetSoundboardScopePins.select({where: TetatetSoundboardScopePins.where.eq('user_id')});
const scopePin = TetatetSoundboardScopePins.select({
	where: [TetatetSoundboardScopePins.where.eq('user_id'), TetatetSoundboardScopePins.where.eq('scope')],
	limit: 1,
});
const scopeUsers = TetatetSoundboardScopePins.select({columns: ['user_id']});
const blockGuilds = TetatetSoundBlock.select({columns: ['guild_id']});
export class SoundboardReferenceRepository {
	listFavorites(userId: bigint) {
		return fetchMany<TetatetSoundFavoriteRow>(favorites.bind({user_id: userId}));
	}
	getFavorite(userId: bigint, soundId: bigint) {
		return fetchOne<TetatetSoundFavoriteRow>(favorite.bind({user_id: userId, sound_id: soundId}));
	}
	async countFavorites(userId: bigint) {
		return (await this.listFavorites(userId)).length;
	}
	async insertFavorite(row: TetatetSoundFavoriteRow) {
		await new BatchBuilder()
			.addPrepared(TetatetSoundFavorite.upsertAll(row))
			.addPrepared(
				TetatetSoundFavoriteBySound.upsertAll({
					sound_id: row.sound_id,
					user_id: row.user_id,
					created_at: row.created_at,
				}),
			)
			.execute();
	}
	async deleteFavorite(userId: bigint, soundId: bigint) {
		await new BatchBuilder()
			.addPrepared(TetatetSoundFavorite.deleteByPk({user_id: userId, sound_id: soundId}))
			.addPrepared(TetatetSoundFavoriteBySound.deleteByPk({sound_id: soundId, user_id: userId}))
			.execute();
	}
	async listFavoritersOfSound(soundId: bigint, limit: number) {
		const query = TetatetSoundFavoriteBySound.select({
			where: TetatetSoundFavoriteBySound.where.eq('sound_id'),
			limit: limit + 1,
		});
		const rows = await fetchMany<TetatetSoundFavoriteBySoundRow>(query.bind({sound_id: soundId}));
		return {userIds: rows.slice(0, limit).map((row) => row.user_id), more: rows.length > limit};
	}
	async getUserSettings(userId: bigint): Promise<{
		legacyPins: Array<SoundboardSoundRef | null>;
		legacyPinsHash: string;
		pinsMigratedAt: Date | null;
		pinsMigratedHash: string | null;
		volume: number;
	}> {
		const row = await fetchOne<TetatetSoundboardUserRow>(settings.bind({user_id: userId}));
		let pins: Array<SoundboardSoundRef | null> = [];
		if (row?.pins) {
			try {
				const parsed = z.array(SoundboardSoundRef.nullable()).max(SOUNDBOARD_MAX_PINS).safeParse(JSON.parse(row.pins));
				if (parsed.success) pins = parsed.data;
				else Logger.warn({user_id: String(userId)}, 'invalid soundboard pins');
			} catch {
				Logger.warn({user_id: String(userId)}, 'invalid soundboard pins');
			}
		}
		return {
			legacyPins: pins,
			legacyPinsHash: createHash('sha256')
				.update(row?.pins ?? '')
				.digest('hex'),
			pinsMigratedAt: row?.pins_migrated_at ?? null,
			pinsMigratedHash: row?.pins_migrated_hash ?? null,
			volume: row?.volume ?? SOUNDBOARD_DEFAULT_VOLUME,
		};
	}
	private parseScopePins(row: TetatetSoundboardScopePinsRow) {
		let slots: Array<SoundboardSoundRef | null> = [];
		try {
			const parsed = z.array(SoundboardSoundRef.nullable()).max(SOUNDBOARD_MAX_PINS).safeParse(JSON.parse(row.slots));
			if (!parsed.success) throw new Error('invalid slots');
			slots = parsed.data;
		} catch {
			Logger.warn({user_id: String(row.user_id), scope: row.scope}, 'invalid soundboard scope pins');
		}
		return {scope: row.scope, slots, version: Number(row.version ?? 0)};
	}
	async listScopePins(userId: bigint) {
		return (await fetchMany<TetatetSoundboardScopePinsRow>(scopePins.bind({user_id: userId}))).map((row) =>
			this.parseScopePins(row),
		);
	}
	async getScopePins(userId: bigint, scope: string) {
		const row = await fetchOne<TetatetSoundboardScopePinsRow>(scopePin.bind({user_id: userId, scope}));
		return row ? this.parseScopePins(row) : null;
	}
	async putScopePins(
		userId: bigint,
		scope: string,
		slots: Array<SoundboardSoundRef | null>,
		previousVersion: number,
		now: Date,
	) {
		const version = Math.max(previousVersion + 1, now.getTime());
		await upsertOne(
			TetatetSoundboardScopePins.upsertAll({
				user_id: userId,
				scope,
				slots: JSON.stringify(slots),
				version: BigInt(version),
				updated_at: now,
			}),
		);
		return version;
	}
	async deleteScopePins(userId: bigint, scope: string) {
		await deleteOneOrMany(TetatetSoundboardScopePins.deleteByPk({user_id: userId, scope}));
	}
	async markPinsMigrated(userId: bigint, hash: string, now: Date) {
		await upsertOne(
			TetatetSoundboardUser.patchByPk(
				{user_id: userId},
				{pins_migrated_at: Db.set(now), pins_migrated_hash: Db.set(hash), updated_at: Db.set(now)},
			),
		);
	}
	async patchVolume(userId: bigint, volume: number, now: Date) {
		await upsertOne(
			TetatetSoundboardUser.patchByPk({user_id: userId}, {volume: Db.set(volume), updated_at: Db.set(now)}),
		);
	}
	getBlock(guildId: bigint, soundId: bigint) {
		return fetchOne<TetatetSoundBlockRow>(block.bind({guild_id: guildId, sound_id: soundId}));
	}
	listBlocks(guildId: bigint) {
		return fetchMany<TetatetSoundBlockRow>(blocks.bind({guild_id: guildId}));
	}
	async upsertBlock(row: TetatetSoundBlockRow) {
		await upsertOne(TetatetSoundBlock.upsertAll(row));
	}
	async deleteBlock(guildId: bigint, soundId: bigint) {
		await deleteOneOrMany(TetatetSoundBlock.deleteByPk({guild_id: guildId, sound_id: soundId}));
	}
	async listReferenceUserIds(): Promise<Array<bigint>> {
		const ids = new Set<bigint>();
		for (const query of [favoriteUsers, settingsUsers, scopeUsers]) {
			let pageState: string | null = null;
			do {
				const page: {rows: Array<{user_id: bigint}>; pageState: string | null} = await fetchPage(
					query.bind({}),
					undefined,
					{pageSize: SOUNDBOARD_REFERENCE_SCAN_PAGE_SIZE, pageState},
				);
				for (const row of page.rows) ids.add(row.user_id);
				pageState = page.pageState;
			} while (pageState !== null);
		}
		return [...ids];
	}
	async listBlockGuildIds(): Promise<Array<bigint>> {
		const ids = new Set<bigint>();
		let pageState: string | null = null;
		do {
			const page: {rows: Array<{guild_id: bigint}>; pageState: string | null} = await fetchPage(
				blockGuilds.bind({}),
				undefined,
				{pageSize: SOUNDBOARD_REFERENCE_SCAN_PAGE_SIZE, pageState},
			);
			for (const row of page.rows) ids.add(row.guild_id);
			pageState = page.pageState;
		} while (pageState !== null);
		return [...ids];
	}
	async deleteUserReferences(userId: bigint) {
		const rows = await this.listFavorites(userId);
		for (const row of await this.listScopePins(userId)) await this.deleteScopePins(userId, row.scope);
		for (const row of rows) await this.deleteFavorite(userId, row.sound_id);
		await deleteOneOrMany(TetatetSoundboardUser.deleteByPk({user_id: userId}));
		return rows.length;
	}
}
