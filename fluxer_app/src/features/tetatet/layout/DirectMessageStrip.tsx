// SPDX-License-Identifier: AGPL-3.0-or-later

import Accessibility from '@app/features/accessibility/state/Accessibility';
import {getChannelUnreadState} from '@app/features/app/components/layout/utils/ChannelUnreadState';
import {GroupDMAvatar} from '@app/features/app/components/shared/GroupDMAvatar';
import RuntimeConfig from '@app/features/app/state/RuntimeConfig';
import {getDmRouteChannelId} from '@app/features/channel/components/direct_message/DMListHelpers';
import type {Channel} from '@app/features/channel/models/Channel';
import Channels from '@app/features/channel/state/Channels';
import * as ChannelUtils from '@app/features/channel/utils/ChannelUtils';
import {getSortedDmChannels} from '@app/features/messaging/utils/DmChannelUtils';
import * as NavigationCommands from '@app/features/navigation/commands/NavigationCommands';
import {useLocation} from '@app/features/platform/components/router/RouterReact';
import ReadStates from '@app/features/read_state/state/ReadStates';
import {DirectMessageStripView, type StripRow} from '@app/features/tetatet/layout/DirectMessageStripView';
import {STRIP_LABEL, STRIP_UNREAD} from '@app/features/tetatet/layout/SidebarCollapseMessages';
import {ListStatusAwareAvatar} from '@app/features/ui/components/StatusAwareAvatar';
import UserGuildSettings from '@app/features/user/state/UserGuildSettings';
import Users from '@app/features/user/state/Users';
import {ME} from '@fluxer/constants/src/AppConstants';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';

const AVATAR_SIZE = 32;

function buildRow(channel: Channel, selectedId: string | null): StripRow | null {
	const isGroupDM = channel.type === ChannelTypes.GROUP_DM;
	const recipient = isGroupDM ? null : (Users.getUser(channel.recipientIds[0]) ?? null);
	if (!isGroupDM && !recipient) return null;
	const mentionCount = ReadStates.getMentionCount(channel.id);
	const unreadState = getChannelUnreadState({
		hasUnread: ReadStates.hasUnread(channel.id),
		unreadCount: ReadStates.getUnreadCount(channel.id),
		mentionCount,
		isMuted: UserGuildSettings.isChannelDirectlyMuted(null, channel.id),
		showFadedUnreadOnMutedChannels: Accessibility.showFadedUnreadOnMutedChannels,
	});
	return {
		id: channel.id,
		name: ChannelUtils.getDMDisplayName(channel),
		selected: selectedId === channel.id,
		unread: unreadState.shouldShowUnreadIndicator,
		mention: unreadState.hasMentions,
		avatar: isGroupDM ? (
			<GroupDMAvatar
				channel={channel}
				size={AVATAR_SIZE}
				data-flx="tetatet.layout.direct-message-strip.group-dm-avatar"
			/>
		) : (
			<ListStatusAwareAvatar
				user={recipient}
				size={AVATAR_SIZE}
				showOffline={true}
				data-flx="tetatet.layout.direct-message-strip.status-aware-avatar"
			/>
		),
		onSelect: () => NavigationCommands.selectChannel(ME, channel.id),
	};
}

export const DirectMessageStrip = observer(function DirectMessageStrip() {
	const {i18n} = useLingui();
	const location = useLocation();
	const currentUserId = Users.currentUser?.id;
	const channels = RuntimeConfig.directMessagesDisabled ? [] : getSortedDmChannels(Channels.dmChannels, currentUserId);
	const routeChannelId = getDmRouteChannelId(location.pathname);
	const selectedId = routeChannelId && routeChannelId !== currentUserId ? routeChannelId : null;
	const rows = channels.map((channel) => buildRow(channel, selectedId)).filter((row): row is StripRow => row !== null);
	return (
		<DirectMessageStripView
			label={i18n._(STRIP_LABEL)}
			unreadLabel={i18n._(STRIP_UNREAD)}
			rows={rows}
			data-flx="tetatet.layout.direct-message-strip.direct-message-strip-view"
		/>
	);
});
