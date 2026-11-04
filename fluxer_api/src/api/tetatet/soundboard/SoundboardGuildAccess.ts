// SPDX-License-Identifier: AGPL-3.0-or-later
import type {UserID} from '@app/api/BrandedTypes';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import type {Channel} from '@app/api/models/Channel';
import {ALL_PERMISSIONS, ChannelTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardError} from './SoundboardErrors';

export async function resolveGuildSoundboardAccess({
	userId,
	channel,
	now,
	picker = false,
}: {
	userId: UserID;
	channel: Channel;
	now: number;
	picker?: boolean;
}) {
	const guildId = channel.guildId!;
	const member = await getGuildRepository().getMember(guildId, userId);
	if (!member) throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_CHANNEL, 404);
	let permissions = await getGatewayService()
		.getUserPermissions({guildId, userId, channelId: channel.id})
		.catch(() => {
			throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		});
	if (permissions & Permissions.ADMINISTRATOR) permissions = ALL_PERMISSIONS;
	if (!(permissions & Permissions.VIEW_CHANNEL)) throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_CHANNEL, 404);
	if (channel.type !== ChannelTypes.GUILD_VOICE)
		throw new SoundboardError(SoundboardErrorCodes.CHANNEL_NOT_SUPPORTED, 403);
	if (!(permissions & Permissions.USE_SOUNDBOARD))
		throw new SoundboardError(SoundboardErrorCodes.MISSING_PERMISSION, 403, {permission: 'USE_SOUNDBOARD'});
	if (!picker && !(permissions & Permissions.SPEAK))
		throw new SoundboardError(SoundboardErrorCodes.MISSING_PERMISSION, 403, {permission: 'SPEAK'});
	if (!picker && member.communicationDisabledUntil !== null && member.communicationDisabledUntil.getTime() > now)
		throw new SoundboardError(SoundboardErrorCodes.TIMED_OUT, 403);
	return {guildId, member, permissions};
}
