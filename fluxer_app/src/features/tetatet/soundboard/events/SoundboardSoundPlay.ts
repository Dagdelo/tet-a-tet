// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {startSoundboardCallSession} from '@app/features/tetatet/soundboard/playback/SoundboardCallSession';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {SOUNDBOARD_PLAYED_TOAST_DESCRIPTOR} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {trackSpeakingPlay} from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import SoundboardListenerPrefs from '@app/features/tetatet/soundboard/state/SoundboardListenerPrefs';
import SoundboardRecentlyHeard from '@app/features/tetatet/soundboard/state/SoundboardRecentlyHeard';
import SoundboardSeenPlays from '@app/features/tetatet/soundboard/state/SoundboardSeenPlays';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import Users from '@app/features/user/state/Users';
import {getDisplayName, getNickname} from '@app/features/user/utils/NicknameUtils';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import LocalVoiceState from '@app/features/voice/state/LocalVoiceState';
import ParticipantVolume from '@app/features/voice/state/ParticipantVolume';
import {SOUNDBOARD_PLAY_MAX_AGE_MS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardSoundPlayEvent} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {i18n} from '@lingui/core';

const logger = new Logger('SoundboardSoundPlay');

const TOAST_THROTTLE_MS = 2_000;

let lastToastAt = Number.NEGATIVE_INFINITY;

export function resetSoundboardToastThrottle(): void {
	lastToastAt = Number.NEGATIVE_INFINITY;
}

function showPlayedToast(senderId: string, guildId: string | null, channelId: string): void {
	const now = Date.now();
	if (now - lastToastAt < TOAST_THROTTLE_MS) return;
	lastToastAt = now;
	const user = Users.getUser(senderId);
	if (!user) return;
	ToastCommands.createToast({
		type: 'info',
		children: i18n._(SOUNDBOARD_PLAYED_TOAST_DESCRIPTOR, {
			name: guildId !== null ? getNickname(user, guildId, channelId) : getDisplayName(user),
		}),
	});
}

export async function handleSoundboardSoundPlay(data: unknown, _context: GatewayHandlerContext): Promise<void> {
	if (!isSoundboardEnabled()) return;

	const parsed = SoundboardSoundPlayEvent.safeParse(data);
	if (!parsed.success) {
		logger.warn('Dropped malformed soundboard play event', {
			paths: parsed.error.issues.map((issue) => issue.path.join('.')),
		});
		return;
	}
	const event = parsed.data;
	const receivedAtLocal = Date.now();

	if (!MediaEngine.connected || MediaEngine.channelId !== event.channel_id) return;
	if (SoundboardSeenPlays.hasSeen(event.play_id)) return;
	SoundboardSeenPlays.markSeen(event.play_id);

	const callKey = `${event.channel_id}:${MediaEngine.connectionId}`;
	const isCurrent = (): boolean =>
		MediaEngine.connected && `${MediaEngine.channelId}:${MediaEngine.connectionId}` === callKey;

	startSoundboardCallSession();
	if (!SoundboardServerClock.hasSample()) {
		const synced = await SoundboardServerClock.ensureSample();
		if (!synced) {
			logger.debug('Dropped soundboard play', {play_id: event.play_id, reason: 'no_clock'});
			return;
		}
	}
	if (!isCurrent()) return;
	const receiveMs = SoundboardServerClock.serverNow() - (Date.now() - receivedAtLocal);
	if (SoundboardServerClock.serverNow() - event.issued_at > SOUNDBOARD_PLAY_MAX_AGE_MS) return;

	if (event.sender_id !== Users.currentUserId) {
		SoundboardRecentlyHeard.record({
			soundId: event.sound.id,
			name: event.sound.name,
			ownerKind: event.sound.owner_kind,
			ownerId: event.sound.owner_id,
			senderId: event.sender_id,
			heardAt: SoundboardServerClock.serverNow(),
		});
	}

	if (LocalVoiceState.getSelfDeaf()) return;
	if (ParticipantVolume.isLocalMuted(event.sender_id)) return;
	if (SoundboardListenerPrefs.isSoundMuted(event.sound.id)) return;

	const ring = trackSpeakingPlay(event.sender_id);
	await SoundboardPlaybackEngine.play({
		hash: event.sound.hash,
		url: event.url,
		issuedAt: event.issued_at,
		playId: event.play_id,
		receiveMs,
		isCurrent,
		onStarted: () => {
			ring.onStarted();
			if (event.sender_id !== Users.currentUserId) showPlayedToast(event.sender_id, event.guild_id, event.channel_id);
		},
		onEnded: ring.onEnded,
	});
}
