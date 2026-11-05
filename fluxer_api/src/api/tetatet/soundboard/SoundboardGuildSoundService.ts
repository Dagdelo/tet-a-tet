// SPDX-License-Identifier: AGPL-3.0-or-later
import {randomUUID} from 'node:crypto';
import type {GuildID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getGuildAuditLogService} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {assertAccountNotLimited} from '@app/api/user/AccountLimit';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	SOUNDBOARD_MAX_DEFAULT_SOUNDS,
	SOUNDBOARD_MAX_GUILD_SOUNDS,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {recordSoundboardAudit, soundAuditSnapshot, soundUpdateChanges} from './SoundboardAudit';
import {SoundboardError} from './SoundboardErrors';
import {assertSoundboardPermission, resolveGuildManageAccess} from './SoundboardGuildManageAccess';
import {checkSoundboardIpLimit} from './SoundboardIpLimits';
import {defaultsQuotaScope, guildQuotaScope, reserveQuotaSlot} from './SoundboardQuotaScopes';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import {
	beginDelete,
	createSoundForOwner,
	finishDelete,
	markDeleting,
	releaseSoundQuotas,
	withGuildLifecycleLock,
	withSoundLock,
} from './SoundboardSoundService';
import {SoundboardSuggestionRepository} from './SoundboardSuggestionRepository';
import type {TetatetSoundRow} from './SoundboardTables';
import {mintSoundboardUrl} from './SoundboardUrlSigner';
import {removeFavoritesForSound} from './SoundboardUserStateService';

const repo = new SoundboardRepository();
const unknown = () => new SoundboardError(SoundboardErrorCodes.UNKNOWN_SOUND, 404);
function owned(row: TetatetSoundRow | null, guildId: GuildID): row is TetatetSoundRow {
	return !!row && row.owner_kind === 'guild' && row.owner_id === guildId;
}
function assertModify(permissions: bigint, row: TetatetSoundRow, user: User) {
	const own = row.creator_id === user.id;
	assertSoundboardPermission(
		permissions,
		own ? 'CREATE_EXPRESSIONS' : 'MANAGE_EXPRESSIONS',
		own ? [Permissions.CREATE_EXPRESSIONS, Permissions.MANAGE_EXPRESSIONS] : [Permissions.MANAGE_EXPRESSIONS],
	);
}
async function live(guildId: GuildID): Promise<Array<TetatetSoundRow>> {
	const entries = await repo.listByOwner('guild', guildId);
	const rows = await Promise.all(entries.filter((e) => e.state === 'live').map((e) => repo.getSound(e.sound_id)));
	return rows
		.filter((r): r is TetatetSoundRow => r !== null && r.state === 'live')
		.sort(
			(a, b) =>
				a.created_at.getTime() - b.created_at.getTime() ||
				Number(a.sound_id > b.sound_id) - Number(a.sound_id < b.sound_id),
		);
}
export class SoundboardGuildSoundService {
	async list({user, ipKey, guildId}: {user: User; ipKey: string | null; guildId: GuildID}) {
		await checkSoundboardIpLimit('mint', ipKey);
		await resolveGuildManageAccess({user, guildId});
		return (await live(guildId)).map((row) => ({
			row,
			...mintSoundboardUrl({
				soundId: String(row.sound_id),
				hash: row.hash,
				userId: String(user.id),
				nowMs: getSoundboardDeps().now(),
			}),
		}));
	}
	async listLiveDefaults(guildId: GuildID) {
		return (await live(guildId)).filter((row) => row.is_default);
	}
	async create(input: {
		user: User;
		ipKey: string | null;
		guildId: GuildID;
		name: string;
		emoji: string | null;
		base64: string;
		reason: string | null;
	}) {
		assertAccountNotLimited(input.user);
		await checkSoundboardIpLimit('upload', input.ipKey);
		const {permissions} = await resolveGuildManageAccess(input);
		assertSoundboardPermission(permissions, 'CREATE_EXPRESSIONS', [Permissions.CREATE_EXPRESSIONS]);
		const row = await createSoundForOwner({
			...input,
			owner: {kind: 'guild', id: input.guildId},
			quotas: [
				{
					scope: guildQuotaScope(input.guildId),
					limit: SOUNDBOARD_MAX_GUILD_SOUNDS,
					full: () => new SoundboardError(SoundboardErrorCodes.MAX_SOUNDS, 400, {max: SOUNDBOARD_MAX_GUILD_SOUNDS}),
				},
			],
			ipBucketChecked: true,
		});
		await recordSoundboardAudit({
			guildId: input.guildId,
			actorId: input.user.id,
			action: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE,
			targetId: String(row.sound_id),
			reason: input.reason,
			changes: getGuildAuditLogService().computeChanges(null, soundAuditSnapshot(row)),
		});
		return row;
	}
	async update(input: {
		user: User;
		ipKey: string | null;
		guildId: GuildID;
		soundId: bigint;
		name?: string;
		emoji?: string | null;
		isDefault?: boolean;
		reason: string | null;
	}) {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		const {permissions} = await resolveGuildManageAccess(input);
		return withSoundLock(input.soundId, async (row) => {
			if (!owned(row, input.guildId) || row.state !== 'live') throw unknown();
			if (input.name !== undefined || input.emoji !== undefined) assertModify(permissions, row, input.user);
			if (input.isDefault !== undefined)
				assertSoundboardPermission(permissions, 'MANAGE_EXPRESSIONS', [Permissions.MANAGE_EXPRESSIONS]);
			const next = {
				...row,
				name: input.name ?? row.name,
				emoji: input.emoji === undefined ? row.emoji : input.emoji,
				is_default: input.isDefault ?? row.is_default,
			};
			if (next.name === row.name && next.emoji === row.emoji && next.is_default === row.is_default) return row;
			const deps = getSoundboardDeps();
			const scope = defaultsQuotaScope(input.guildId);
			let reservation: string | null = null;
			let written = false;
			if (!row.is_default && next.is_default) {
				reservation = randomUUID();
				if (
					(await reserveQuotaSlot({
						scope,
						limit: SOUNDBOARD_MAX_DEFAULT_SOUNDS,
						reservationId: reservation,
						nowMs: deps.now(),
					})) === 'full'
				)
					throw new SoundboardError(SoundboardErrorCodes.MAX_DEFAULTS, 400, {max: SOUNDBOARD_MAX_DEFAULT_SOUNDS});
			}
			next.updated_at = new Date(deps.now());
			try {
				await repo.updateSound(next);
				written = true;
			} finally {
				if (reservation) {
					if (written)
						await deps.kv
							.commitQuota(scope, reservation)
							.catch((error) => Logger.error({error}, 'Soundboard quota commit failed'));
					else await deps.kv.releaseQuota(scope, reservation);
				}
			}
			if (row.is_default && !next.is_default)
				await deps.kv
					.releaseQuota(scope, null)
					.catch((error) => Logger.error({error}, 'Soundboard quota release failed'));
			await recordSoundboardAudit({
				guildId: input.guildId,
				actorId: input.user.id,
				action: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE,
				targetId: String(row.sound_id),
				reason: input.reason,
				changes: soundUpdateChanges(row, next),
			});
			return next;
		});
	}
	async delete(input: {user: User; ipKey: string | null; guildId: GuildID; soundId: bigint; reason: string | null}) {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		const {permissions} = await resolveGuildManageAccess(input);
		let finished = false;
		await withSoundLock(input.soundId, async (row) => {
			if (!owned(row, input.guildId) || row.state === 'pending') throw unknown();
			assertModify(permissions, row, input.user);
			if (row.state === 'deleted') return;
			if (row.state === 'live') {
				await markDeleting(row);
				const {duration_ms: _, ...snapshot} = soundAuditSnapshot(row);
				await recordSoundboardAudit({
					guildId: input.guildId,
					actorId: input.user.id,
					action: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE,
					targetId: String(row.sound_id),
					reason: input.reason,
					changes: getGuildAuditLogService().computeChanges(snapshot, null),
				});
			}
			await releaseSoundQuotas(row);
			await finishDelete(input.soundId);
			finished = true;
		});
		if (finished) await removeFavoritesForSound(input.soundId);
	}
}
export class SoundboardGuildPurgeError extends Error {
	constructor(public readonly details: {guildId: GuildID; failedSoundIds: Array<bigint>}) {
		super(`Failed to purge soundboard sounds for guild ${details.guildId}: ${details.failedSoundIds.join(', ')}`);
		this.name = 'SoundboardGuildPurgeError';
	}
}
export async function purgeSoundboardGuildSounds(guildId: GuildID): Promise<{deleted: number}> {
	const deps = getSoundboardDeps();
	// Creates commit under this lock and re-check the flag, so none can land after the owner snapshot below.
	await withGuildLifecycleLock(guildId, () => deps.kv.markGuildPurging(String(guildId)));
	const entries = await repo.listByOwner('guild', guildId);
	const failedSoundIds: Array<bigint> = [];
	let deleted = 0;
	for (const entry of entries.filter((e) => e.state !== 'deleted')) {
		try {
			await withSoundLock(entry.sound_id, async (row) => {
				if (!owned(row, guildId) || row.state === 'deleted') return;
				await beginDelete(row);
				await finishDelete(row.sound_id);
				if (row.approval === 'pending')
					await new SoundboardSuggestionRepository()
						.deleteIndex(row.creator_id, row.sound_id)
						.catch((error) =>
							Logger.error({error, soundId: String(row.sound_id)}, 'Soundboard suggestion index deletion failed'),
						);
				deleted++;
			});
		} catch (error) {
			failedSoundIds.push(entry.sound_id);
			Logger.error({error, guildId: String(guildId), soundId: String(entry.sound_id)}, 'Soundboard guild purge failed');
		}
	}
	if (failedSoundIds.length) throw new SoundboardGuildPurgeError({guildId, failedSoundIds});
	return {deleted};
}
let override: SoundboardGuildSoundService | null = null;
const service = new SoundboardGuildSoundService();
export function getSoundboardGuildSoundService() {
	return override ?? service;
}
export function setSoundboardGuildSoundServiceForTesting(value: SoundboardGuildSoundService | null) {
	override = value;
}
