// SPDX-License-Identifier: AGPL-3.0-or-later
import type {GuildID} from '@app/api/BrandedTypes';
import {getGuildAuditLogService} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {inputValidationErrorFromZodIssues} from '@app/api/Validator';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	SOUNDBOARD_POLICY_LOCK_TTL_SECONDS,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {
	SoundboardPolicy,
	SoundboardPolicyUpdateRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {ZodError} from 'zod';
import {recordSoundboardAudit} from './SoundboardAudit';
import {SoundboardError} from './SoundboardErrors';
import {assertSoundboardPermission, resolveGuildManageAccess} from './SoundboardGuildManageAccess';
import {checkSoundboardIpLimit} from './SoundboardIpLimits';
import {soundboardPolicyLockKey} from './SoundboardKeys';
import {getSoundboardPolicyRepository} from './SoundboardPolicyRepository';
import {getSoundboardDeps} from './SoundboardServices';

const busy = () => new SoundboardError(SoundboardErrorCodes.POLICY_BUSY, 409);
export class SoundboardPolicyService {
	async get({user, guildId}: {user: User; guildId: GuildID}): Promise<SoundboardPolicy> {
		await resolveGuildManageAccess({user, guildId});
		return getSoundboardPolicyRepository().getPolicy(guildId);
	}
	async update(input: {
		user: User;
		ipKey: string | null;
		guildId: GuildID;
		patch: SoundboardPolicyUpdateRequest;
		reason: string | null;
	}): Promise<SoundboardPolicy> {
		await checkSoundboardIpLimit('mutate', input.ipKey);
		const {permissions} = await resolveGuildManageAccess(input);
		assertSoundboardPermission(permissions, 'MANAGE_GUILD', [Permissions.MANAGE_GUILD]);
		const deps = getSoundboardDeps();
		for (let i = 0; i < 50; i++) {
			const result = await deps.kv.withLock(
				soundboardPolicyLockKey(String(input.guildId)),
				SOUNDBOARD_POLICY_LOCK_TTL_SECONDS,
				async () => {
					const repo = getSoundboardPolicyRepository();
					for (let attempt = 0; attempt < 3; attempt++) {
						const {policy: old, row} = await repo.getPolicyForWrite(input.guildId);
						const patch = Object.fromEntries(Object.entries(input.patch).filter(([, value]) => value !== undefined));
						const next = {...old, ...patch};
						const changes = getGuildAuditLogService().computeChanges(old, next);
						if (!changes.length) return old;
						let applied: boolean;
						try {
							applied = await repo.compareAndSetPolicy(input.guildId, row, next, input.user.id, new Date(deps.now()));
						} catch (error) {
							if (error instanceof ZodError) throw inputValidationErrorFromZodIssues(error.issues);
							throw error;
						}
						if (!applied) continue;
						await recordSoundboardAudit({
							guildId: input.guildId,
							actorId: input.user.id,
							action: AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE,
							targetId: String(input.guildId),
							reason: input.reason,
							changes,
						});
						return next;
					}
					throw busy();
				},
			);
			if (result.locked) return result.value;
			if (i < 49) await new Promise((resolve) => setTimeout(resolve, 20));
		}
		throw busy();
	}
}
let instance: SoundboardPolicyService | null = null;
export function getSoundboardPolicyService(): SoundboardPolicyService {
	return (instance ??= new SoundboardPolicyService());
}
export function setSoundboardPolicyServiceForTesting(service: SoundboardPolicyService | null): void {
	instance = service;
}
