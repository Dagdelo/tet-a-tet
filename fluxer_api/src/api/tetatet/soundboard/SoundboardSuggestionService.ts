// SPDX-License-Identifier: AGPL-3.0-or-later
import {randomUUID} from 'node:crypto';
import {createChannelID, createGuildID, createUserID, type GuildID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getChannelRepository, getGuildRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {assertAccountNotLimited} from '@app/api/user/AccountLimit';
import {mapUserToPartialResponse} from '@app/api/user/UserMappers';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	SOUNDBOARD_MAX_DEFAULT_SOUNDS,
	SOUNDBOARD_MAX_GUILD_SOUNDS,
	SOUNDBOARD_MAX_PENDING_SUGGESTIONS,
	SOUNDBOARD_MAX_PENDING_SUGGESTIONS_PER_MEMBER,
	SOUNDBOARD_SUGGESTION_HISTORY_DAYS,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {generateSnowflake} from '@fluxer/snowflake/src/Snowflake';
import {recordSoundboardAudit, suggestionApproveChanges, suggestionRejectChanges} from './SoundboardAudit';
import {SoundboardError} from './SoundboardErrors';
import {resolveGuildSoundboardAccess} from './SoundboardGuildAccess';
import {assertSoundboardPermission, resolveGuildManageAccess} from './SoundboardGuildManageAccess';
import {checkSoundboardIpLimit} from './SoundboardIpLimits';
import {soundLockKey} from './SoundboardKeys';
import {getSoundboardPolicyRepository} from './SoundboardPolicyRepository';
import {
	defaultsQuotaScope,
	guildQuotaScope,
	memberSuggestionQuotaScope,
	reserveQuotaSlot,
	suggestionQuotaScope,
} from './SoundboardQuotaScopes';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import {
	createSoundForOwner,
	finishDelete,
	markDeleting,
	releaseSoundQuotas,
	retryLock,
	suggestionQuotaScopesForSound,
	withGuildLifecycleLock,
	withSoundLock,
} from './SoundboardSoundService';
import {SoundboardSuggestionRepository, SUGGESTION_INDEX_WRITE_WINDOW_MS} from './SoundboardSuggestionRepository';
import {toSuggestionEntry} from './SoundboardSuggestionSerializers';
import type {TetatetSoundRow} from './SoundboardTables';
import {mintSoundboardUrl} from './SoundboardUrlSigner';

const sounds = new SoundboardRepository();
const index = new SoundboardSuggestionRepository();
const unknown = () => new SoundboardError(SoundboardErrorCodes.UNKNOWN_SOUND, 404);
type Access = {user: User; guildId: GuildID; ipKey: string | null};
const pending = (row: TetatetSoundRow | null, guildId: bigint): row is TetatetSoundRow =>
	row !== null &&
	row.owner_kind === 'guild' &&
	row.owner_id === guildId &&
	row.approval === 'pending' &&
	row.state === 'pending';
export async function isSuggesterMember(row: TetatetSoundRow): Promise<boolean> {
	const member = await getGuildRepository().getMember(createGuildID(row.owner_id), createUserID(row.creator_id));
	return !!member && member.joinedAt.getTime() <= row.created_at.getTime();
}
export async function closeSuggestion(
	row: TetatetSoundRow,
	decision: {approval: 'rejected' | 'withdrawn'; reviewedBy: bigint | null; reason: string | null},
): Promise<TetatetSoundRow> {
	const updated = {
		...row,
		approval: decision.approval,
		reviewed_by: decision.reviewedBy,
		reviewed_at: new Date(getSoundboardDeps().now()),
		review_reason: decision.reason,
	};
	await markDeleting(updated);
	await releaseSoundQuotas(updated);
	await finishDelete(row.sound_id);
	await index
		.deleteIndex(row.creator_id, row.sound_id)
		.catch((error) => Logger.error({error}, 'Soundboard suggestion index deletion failed'));
	return (await sounds.getSound(row.sound_id)) ?? updated;
}
export async function withdrawSuggestionAsSystem(soundId: bigint, guildId: bigint, userId: bigint): Promise<void> {
	await retryLock(
		soundLockKey(String(soundId)),
		30,
		async () => {
			const row = await sounds.getSound(soundId);
			if (pending(row, guildId) && row.creator_id === userId)
				await closeSuggestion(row, {approval: 'withdrawn', reviewedBy: null, reason: null});
		},
		{tries: 120, delayMs: 100},
	);
}
async function rowsForGuild(guildId: bigint, pendingOnly = false) {
	const owners = await sounds.listByOwner('guild', guildId);
	const candidates = owners.filter((row) =>
		pendingOnly ? row.state === 'pending' && row.approval === 'pending' : row.approval !== null,
	);
	const rows: Array<TetatetSoundRow | null> = [];
	for (let i = 0; i < candidates.length; i += SOUNDBOARD_MAX_PENDING_SUGGESTIONS) {
		rows.push(
			...(await Promise.all(
				candidates.slice(i, i + SOUNDBOARD_MAX_PENDING_SUGGESTIONS).map((row) => sounds.getSound(row.sound_id)),
			)),
		);
	}
	return rows.filter((row): row is TetatetSoundRow => row !== null && row.approval !== null);
}
function entry(row: TetatetSoundRow, userId: bigint, nowMs: number) {
	const url =
		row.state === 'pending' || (row.approval === 'approved' && row.state === 'live')
			? mintSoundboardUrl({soundId: String(row.sound_id), hash: row.hash, userId: String(userId), nowMs})
			: undefined;
	return toSuggestionEntry(row, url);
}
async function listResponse(rows: Array<TetatetSoundRow>, userId: bigint) {
	const now = getSoundboardDeps().now();
	const users = await Promise.all(
		[...new Set(rows.map((row) => row.creator_id))].map((id) => getUserRepository().findUnique(createUserID(id))),
	);
	return {
		server_time: now,
		suggestions: rows.map((row) => entry(row, userId, now)),
		users: users.filter((user): user is User => user !== null).map(mapUserToPartialResponse),
	};
}
export class SoundboardSuggestionService {
	async suggest(input: Access & {channelId: bigint; name: string; emoji: string | null; base64: string}) {
		assertAccountNotLimited(input.user);
		await checkSoundboardIpLimit('upload', input.ipKey);
		await resolveGuildManageAccess(input);
		const channel = await getChannelRepository().channelData.findUnique(createChannelID(input.channelId));
		if (!channel || channel.guildId !== input.guildId)
			throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_CHANNEL, 404);
		const now = getSoundboardDeps().now();
		const {member, permissions} = await resolveGuildSoundboardAccess({
			userId: input.user.id,
			channel,
			now,
			picker: true,
		});
		if (permissions & Permissions.CREATE_EXPRESSIONS)
			throw new SoundboardError(SoundboardErrorCodes.SUGGESTION_NOT_NEEDED, 400);
		if (member.communicationDisabledUntil !== null && member.communicationDisabledUntil.getTime() > now)
			throw new SoundboardError(SoundboardErrorCodes.TIMED_OUT, 403);
		if (!(await getSoundboardPolicyRepository().getPolicy(input.guildId)).allow_suggestions)
			throw new SoundboardError(SoundboardErrorCodes.SUGGESTIONS_DISABLED, 403);
		const soundId = generateSnowflake();
		const createdAt = getSoundboardDeps().now();
		await index
			.insertIndex({
				user_id: input.user.id,
				sound_id: soundId,
				guild_id: input.guildId,
				created_at: new Date(createdAt),
			})
			.catch(() => {
				throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
			});
		try {
			return await createSoundForOwner({
				...input,
				owner: {kind: 'guild', id: input.guildId},
				soundId,
				createdAtMs: createdAt,
				writeDeadlineMs: createdAt + SUGGESTION_INDEX_WRITE_WINDOW_MS,
				initial: {state: 'pending', approval: 'pending'},
				ipBucketChecked: true,
				quotas: [
					{
						scope: memberSuggestionQuotaScope(input.guildId, input.user.id),
						limit: SOUNDBOARD_MAX_PENDING_SUGGESTIONS_PER_MEMBER,
						full: () =>
							new SoundboardError(SoundboardErrorCodes.MAX_SUGGESTIONS, 400, {
								scope: 'member',
								max: SOUNDBOARD_MAX_PENDING_SUGGESTIONS_PER_MEMBER,
							}),
					},
					{
						scope: suggestionQuotaScope(input.guildId),
						limit: SOUNDBOARD_MAX_PENDING_SUGGESTIONS,
						full: () =>
							new SoundboardError(SoundboardErrorCodes.MAX_SUGGESTIONS, 400, {
								scope: 'community',
								max: SOUNDBOARD_MAX_PENDING_SUGGESTIONS,
							}),
					},
				],
			});
		} catch (error) {
			try {
				if (!(await sounds.getSound(soundId))) await index.deleteIndex(input.user.id, soundId);
			} catch {
				/* Prune repairs the index. */
			}
			throw error;
		}
	}
	async listPending(input: Access) {
		await checkSoundboardIpLimit('mint', input.ipKey);
		const {permissions} = await resolveGuildManageAccess(input);
		assertSoundboardPermission(permissions, 'CREATE_EXPRESSIONS', [Permissions.CREATE_EXPRESSIONS]);
		const rows = (await rowsForGuild(input.guildId, true)).filter((row) => pending(row, input.guildId));
		const valid: Array<TetatetSoundRow> = [];
		for (const row of rows) {
			if (await isSuggesterMember(row)) valid.push(row);
			else await withdrawSuggestionAsSystem(row.sound_id, input.guildId, row.creator_id);
		}
		valid.sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || (a.sound_id < b.sound_id ? -1 : 1));
		return listResponse(valid, input.user.id);
	}
	async listMine(input: Access) {
		await checkSoundboardIpLimit('mint', input.ipKey);
		await resolveGuildManageAccess(input);
		const now = getSoundboardDeps().now();
		const rows = (await rowsForGuild(input.guildId)).filter(
			(row) =>
				row.creator_id === input.user.id &&
				(row.approval !== 'approved' ||
					(row.reviewed_at !== null &&
						now - row.reviewed_at.getTime() <= SOUNDBOARD_SUGGESTION_HISTORY_DAYS * 86400000)),
		);
		rows.sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || (a.sound_id > b.sound_id ? -1 : 1));
		return listResponse(rows, input.user.id);
	}
	async approve(
		input: Access & {soundId: bigint; name?: string; emoji?: string | null; isDefault?: boolean; reason: string | null},
	) {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		const {permissions} = await resolveGuildManageAccess(input);
		assertSoundboardPermission(permissions, 'CREATE_EXPRESSIONS', [Permissions.CREATE_EXPRESSIONS]);
		if (input.isDefault)
			assertSoundboardPermission(permissions, 'MANAGE_EXPRESSIONS', [Permissions.MANAGE_EXPRESSIONS]);
		return withSoundLock(input.soundId, async (row) => {
			if (!pending(row, input.guildId)) throw unknown();
			if (!(await isSuggesterMember(row))) {
				await closeSuggestion(row, {approval: 'withdrawn', reviewedBy: null, reason: null});
				throw unknown();
			}
			const deps = getSoundboardDeps();
			const reservations: Array<{scope: string; id: string}> = [];
			let written = false;
			const now = new Date(deps.now());
			const next: TetatetSoundRow = {
				...row,
				state: 'live',
				approval: 'approved',
				reviewed_by: input.user.id,
				reviewed_at: now,
				updated_at: now,
				name: input.name ?? row.name,
				emoji: input.emoji === undefined ? row.emoji : input.emoji,
				is_default: input.isDefault ?? false,
			};
			try {
				const quotas = [
					{
						scope: guildQuotaScope(input.guildId),
						limit: SOUNDBOARD_MAX_GUILD_SOUNDS,
						code: SoundboardErrorCodes.MAX_SOUNDS,
					},
					...(next.is_default
						? [
								{
									scope: defaultsQuotaScope(input.guildId),
									limit: SOUNDBOARD_MAX_DEFAULT_SOUNDS,
									code: SoundboardErrorCodes.MAX_DEFAULTS,
								},
							]
						: []),
				];
				for (const quota of quotas) {
					const id = randomUUID();
					if (
						(await reserveQuotaSlot({scope: quota.scope, limit: quota.limit, reservationId: id, nowMs: deps.now()})) ===
						'full'
					)
						throw new SoundboardError(quota.code, 400, {max: quota.limit});
					reservations.push({scope: quota.scope, id});
				}
				await withGuildLifecycleLock(input.guildId, async () => {
					if (await deps.kv.isGuildPurging(String(input.guildId)))
						throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_GUILD, 404);
					await sounds.updateSound(next);
					written = true;
				});
			} catch (error) {
				if (error instanceof SoundboardError) throw error;
				throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
			} finally {
				for (const reservation of reservations) {
					await (written
						? deps.kv.commitQuota(reservation.scope, reservation.id)
						: deps.kv.releaseQuota(reservation.scope, reservation.id)
					).catch((error) => Logger.error({error, scope: reservation.scope}, 'Soundboard quota cleanup failed'));
				}
			}
			for (const scope of suggestionQuotaScopesForSound(row))
				await deps.kv
					.releaseQuotaOnce(scope, String(row.sound_id))
					.catch((error) => Logger.error({error, scope}, 'Soundboard suggestion quota release failed'));
			await index
				.deleteIndex(row.creator_id, row.sound_id)
				.catch((error) => Logger.error({error}, 'Soundboard suggestion index deletion failed'));
			try {
				await recordSoundboardAudit({
					guildId: input.guildId,
					actorId: input.user.id,
					action: AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_APPROVE,
					targetId: String(row.sound_id),
					reason: input.reason,
					changes: suggestionApproveChanges(next, row),
				});
			} catch (error) {
				Logger.error({error}, 'Soundboard suggestion audit failed');
			}
			return next;
		});
	}
	async reject(input: Access & {soundId: bigint; rejectionReason: string | null; reason: string | null}) {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		const {permissions} = await resolveGuildManageAccess(input);
		assertSoundboardPermission(permissions, 'CREATE_EXPRESSIONS', [Permissions.CREATE_EXPRESSIONS]);
		await withSoundLock(input.soundId, async (row) => {
			if (!pending(row, input.guildId)) throw unknown();
			await closeSuggestion(row, {approval: 'rejected', reviewedBy: input.user.id, reason: input.rejectionReason});
			await recordSoundboardAudit({
				guildId: input.guildId,
				actorId: input.user.id,
				action: AuditLogActionType.TETATET_SOUNDBOARD_SUGGESTION_REJECT,
				targetId: String(row.sound_id),
				reason: input.reason,
				changes: suggestionRejectChanges(row, input.rejectionReason),
			});
		});
	}
	async withdraw(input: Access & {soundId: bigint}) {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		await resolveGuildManageAccess(input);
		const row = await withSoundLock(input.soundId, async (row) => {
			if (!pending(row, input.guildId) || row.creator_id !== input.user.id) throw unknown();
			return closeSuggestion(row, {approval: 'withdrawn', reviewedBy: null, reason: null});
		});
		return entry(row, input.user.id, getSoundboardDeps().now());
	}
}
const service = new SoundboardSuggestionService();
export const getSoundboardSuggestionService = () => service;
