// SPDX-License-Identifier: AGPL-3.0-or-later

import {Routes} from '@app/app/Routes';
import Channels from '@app/features/channel/state/Channels';
import * as ChannelUtils from '@app/features/channel/utils/ChannelUtils';
import Guilds from '@app/features/guild/state/Guilds';
import {CompactCallMenuPanel} from '@app/features/tetatet/layout/CompactCallMenuPanel';
import styles from '@app/features/tetatet/layout/DirectMessageStrip.module.css';
import {
	CALL_JUMP_TO,
	CALL_MENU_DIALOG_LABEL,
	CALL_MENU_LABEL,
} from '@app/features/tetatet/layout/SidebarCollapseMessages';
import {FocusRingWrapper} from '@app/features/ui/components/FocusRingWrapper';
import {usePopout} from '@app/features/ui/hooks/usePopout';
import {Popout} from '@app/features/ui/popover/PopoverPopout';
import {LocalParticipantControls} from '@app/features/voice/components/voice_connection_status/LocalParticipantControls';
import {VoiceDetailsPopout} from '@app/features/voice/components/voice_connection_status/VoiceDetailsPopout';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {useLingui} from '@lingui/react/macro';
import {PhoneCallIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';

/** The call menu of the narrow user area: participant controls, the way back to the call, and the connection details. */
export const CompactCallMenu = observer(function CompactCallMenu() {
	const {i18n} = useLingui();
	const {isOpen, openProps} = usePopout('tetatet-compact-call-menu');
	const channelId = MediaEngine.channelId;
	const guildId = MediaEngine.guildId;
	const channel = channelId ? Channels.getChannel(channelId) : null;
	const guild = guildId ? (Guilds.getGuild(guildId) ?? null) : null;
	if (!channel) return null;
	const isPrivate = channel.isPrivate();
	if (!isPrivate && !guild) return null;
	const route = isPrivate ? Routes.dmChannel(channel.id) : Routes.guildChannel(guild!.id, channel.id);
	const channelName = isPrivate
		? ChannelUtils.getDMDisplayName(channel)
		: channel.name?.trim() || ChannelUtils.getName(channel);
	const channelSourceLabel = isPrivate ? channelName : `${channelName} / ${guild!.name}`;
	const menuLabel = i18n._(CALL_MENU_LABEL);
	return (
		<Popout
			{...openProps}
			position="top"
			offsetMainAxis={16}
			render={({onClose}) => (
				<CompactCallMenuPanel
					label={i18n._(CALL_MENU_DIALOG_LABEL)}
					jumpLabel={i18n._(CALL_JUMP_TO, {channelSourceLabel})}
					route={route}
					onNavigate={onClose}
					controls={<LocalParticipantControls data-flx="tetatet.layout.compact-call-menu.local-participant-controls" />}
					details={
						<VoiceDetailsPopout
							onClose={onClose}
							hideHeader
							data-flx="tetatet.layout.compact-call-menu.voice-details-popout"
						/>
					}
					data-flx="tetatet.layout.compact-call-menu.panel"
				/>
			)}
			data-flx="tetatet.layout.compact-call-menu.popout"
		>
			<FocusRingWrapper focusRingOffset={-2} data-flx="tetatet.layout.compact-call-menu.focus-ring-wrapper">
				<button
					type="button"
					className={styles.stripButton}
					aria-label={menuLabel}
					aria-haspopup="dialog"
					aria-expanded={isOpen}
					data-flx="tetatet.layout.compact-call-menu.trigger.button"
				>
					<PhoneCallIcon
						size={18}
						weight="fill"
						aria-hidden="true"
						data-flx="tetatet.layout.compact-call-menu.phone-call-icon"
					/>
				</button>
			</FocusRingWrapper>
		</Popout>
	);
});
