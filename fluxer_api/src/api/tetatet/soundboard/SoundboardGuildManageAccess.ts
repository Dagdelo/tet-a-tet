// SPDX-License-Identifier: AGPL-3.0-or-later
import type {GuildID} from '@app/api/BrandedTypes';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {ALL_PERMISSIONS, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {GuildFeatures} from '@fluxer/constants/src/GuildConstants';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import {
	SoundboardErrorCodes,
	type SoundboardManagePermission,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardError} from './SoundboardErrors';
export async function resolveGuildManageAccess({user, guildId}: {user: User; guildId: GuildID}) {
	const repo = getGuildRepository();
	const guild = await repo.findUnique(guildId);
	if (
		!guild ||
		guild.features.has(GuildFeatures.UNAVAILABLE_FOR_EVERYONE) ||
		(guild.features.has(GuildFeatures.UNAVAILABLE_FOR_EVERYONE_BUT_STAFF) && !(user.flags & UserFlags.STAFF))
	)
		throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_GUILD, 404);
	const member = await repo.getMember(guildId, user.id);
	if (!member) throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_GUILD, 404);
	let permissions = await getGatewayService()
		.getUserPermissions({guildId, userId: user.id})
		.catch(() => {
			throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		});
	if (guild.ownerId === user.id || permissions & Permissions.ADMINISTRATOR) permissions = ALL_PERMISSIONS;
	return {guild, member, permissions};
}
export const hasSoundboardPermission = (permissions: bigint, bit: bigint) => (permissions & bit) === bit;
export function assertSoundboardPermission(
	permissions: bigint,
	rule: SoundboardManagePermission,
	bits: Array<bigint>,
): void {
	if (!bits.some((bit) => hasSoundboardPermission(permissions, bit)))
		throw new SoundboardError(SoundboardErrorCodes.MISSING_PERMISSION, 403, {permission: rule});
}
