// SPDX-License-Identifier: AGPL-3.0-or-later
import {createUserID, type GuildID} from '@app/api/BrandedTypes';
import {getGuildAuditLogService, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {mapUserToPartialResponse} from '@app/api/user/UserMappers';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	SOUNDBOARD_MAX_BLOCKS_PER_GUILD,
	SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardBlocksResponse} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {recordSoundboardAudit} from './SoundboardAudit';
import {SoundboardError} from './SoundboardErrors';
import {assertSoundboardPermission, resolveGuildManageAccess} from './SoundboardGuildManageAccess';
import {checkSoundboardIpLimit} from './SoundboardIpLimits';
import {blockLockKey} from './SoundboardKeys';
import {SoundboardReferenceRepository} from './SoundboardReferenceRepository';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';

const references = new SoundboardReferenceRepository();
const sounds = new SoundboardRepository();
type Access = {user: User; guildId: GuildID};
type Mutation = Access & {ipKey: string | null; soundId: bigint; reason: string | null};
async function authorize(input: Access) {
	const {permissions} = await resolveGuildManageAccess(input);
	assertSoundboardPermission(permissions, 'MANAGE_EXPRESSIONS', [Permissions.MANAGE_EXPRESSIONS]);
}
async function withBlockLock<T>(guildId: GuildID, fn: () => Promise<T>): Promise<T> {
	for (let i = 0; i < 50; i++) {
		const result = await getSoundboardDeps().kv.withLock(
			blockLockKey(String(guildId)),
			SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS,
			fn,
		);
		if (result.locked) return result.value;
		if (i < 49) await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new SoundboardError(SoundboardErrorCodes.STATE_BUSY, 409);
}
export class SoundboardBlockService {
	async list(input: Access): Promise<SoundboardBlocksResponse> {
		await authorize(input);
		const deps = getSoundboardDeps();
		const now = deps.now();
		const [blocks, plays] = await Promise.all([
			references.listBlocks(input.guildId),
			deps.kv.listExternalPlays(String(input.guildId), now),
		]);
		const blockedIds = new Set(blocks.map((row) => String(row.sound_id)));
		const recent = await Promise.all(
			plays.map(async (play) => {
				const sound = await sounds.getSound(BigInt(play.soundId));
				if (sound?.state !== 'live' || sound.owner_kind !== 'guild' || sound.owner_id === input.guildId) return null;
				const sender = play.senderId ? await getUserRepository().findUnique(createUserID(BigInt(play.senderId))) : null;
				return {
					sound_id: String(sound.sound_id),
					name: sound.name,
					emoji: sound.emoji,
					owner_id: String(sound.owner_id),
					duration_ms: sound.duration_ms,
					last_played_at: play.lastMs,
					last_sender: sender ? mapUserToPartialResponse(sender) : null,
					blocked: blockedIds.has(play.soundId),
				};
			}),
		);
		return {
			server_time: now,
			blocked: blocks
				.sort((a, b) => b.created_at.getTime() - a.created_at.getTime())
				.map((row) => ({
					sound_id: String(row.sound_id),
					name: row.name,
					owner_id: String(row.owner_id),
					blocked_by: String(row.blocked_by),
					blocked_at: row.created_at.toISOString(),
				})),
			recent_external: recent.filter((row) => row !== null).sort((a, b) => b.last_played_at - a.last_played_at),
		};
	}
	async block(input: Mutation): Promise<void> {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		await authorize(input);
		const sound = await sounds.getSound(input.soundId);
		if (sound?.state !== 'live' || sound.owner_kind !== 'guild')
			throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_SOUND, 404);
		await withBlockLock(input.guildId, async () => {
			if (await references.getBlock(input.guildId, input.soundId)) return;
			if ((await references.listBlocks(input.guildId)).length >= SOUNDBOARD_MAX_BLOCKS_PER_GUILD)
				throw new SoundboardError(SoundboardErrorCodes.MAX_BLOCKS, 400, {max: SOUNDBOARD_MAX_BLOCKS_PER_GUILD});
			await references.upsertBlock({
				guild_id: input.guildId,
				sound_id: input.soundId,
				owner_id: sound.owner_id,
				name: sound.name,
				blocked_by: input.user.id,
				created_at: new Date(getSoundboardDeps().now()),
			});
			await recordSoundboardAudit({
				guildId: input.guildId,
				actorId: input.user.id,
				action: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK,
				targetId: String(input.soundId),
				reason: input.reason,
				changes: getGuildAuditLogService().computeChanges(null, {name: sound.name, owner_id: String(sound.owner_id)}),
			});
		});
	}
	async unblock(input: Mutation): Promise<void> {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		await authorize(input);
		await withBlockLock(input.guildId, async () => {
			const row = await references.getBlock(input.guildId, input.soundId);
			if (!row) return;
			await references.deleteBlock(input.guildId, input.soundId);
			await recordSoundboardAudit({
				guildId: input.guildId,
				actorId: input.user.id,
				action: AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK,
				targetId: String(input.soundId),
				reason: input.reason,
				changes: getGuildAuditLogService().computeChanges({name: row.name, owner_id: String(row.owner_id)}, null),
			});
		});
	}
}
const service = new SoundboardBlockService();
export function getSoundboardBlockService() {
	return service;
}
