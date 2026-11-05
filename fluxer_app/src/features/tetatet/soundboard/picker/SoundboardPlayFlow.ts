// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {postSoundboardPlay, toSoundboardError} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import {
	SOUNDBOARD_DEAFENED_DESCRIPTOR,
	SOUNDBOARD_EXTERNAL_NOT_ALLOWED_ERROR_DESCRIPTOR,
	SOUNDBOARD_JOIN_CALL_DESCRIPTOR,
	SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_MUTED_DESCRIPTOR,
	SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR,
	SOUNDBOARD_PLAY_FAILED_DESCRIPTOR,
	SOUNDBOARD_RATE_LIMITED_DESCRIPTOR,
	SOUNDBOARD_SOUND_BLOCKED_ERROR_DESCRIPTOR,
	SOUNDBOARD_TIMED_OUT_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {trackSpeakingPlay} from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';
import SoundboardPickerState from '@app/features/tetatet/soundboard/state/SoundboardPickerState';
import SoundboardSeenPlays from '@app/features/tetatet/soundboard/state/SoundboardSeenPlays';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import Users from '@app/features/user/state/Users';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {SOUNDBOARD_PLAY_MAX_AGE_MS, SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {i18n, type MessageDescriptor} from '@lingui/core';

const logger = new Logger('SoundboardPlayFlow');

const IN_PROGRESS_RETRY_DELAY_MS = 250;

function showError(descriptor: MessageDescriptor): void {
	ToastCommands.createToast({type: 'error', children: i18n._(descriptor)});
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export type SoundboardPlayOutcome = 'played' | 'skipped' | 'not_playable' | 'failed';

export async function playSoundboardSound(sound: SoundboardSoundEntry): Promise<SoundboardPlayOutcome> {
	if (!MediaEngine.connected) return 'skipped';
	const channelId = MediaEngine.channelId;
	const connectionId = MediaEngine.connectionId;
	if (channelId === null) return 'skipped';
	if (connectionId === null) {
		showError(SOUNDBOARD_JOIN_CALL_DESCRIPTOR);
		return 'skipped';
	}

	SoundboardPlaybackEngine.ensureContext();

	const playId = crypto.randomUUID();
	SoundboardSeenPlays.markSeen(playId);
	logger.debug('Soundboard play triggered', {play_id: playId, trigger_ms: SoundboardServerClock.serverNow()});

	const callKey = `${channelId}:${connectionId}`;
	const isCurrent = (): boolean =>
		MediaEngine.connected && `${MediaEngine.channelId}:${MediaEngine.connectionId}` === callKey;
	const request = {sound_id: sound.id, connection_id: connectionId, play_id: playId};

	try {
		let response: Awaited<ReturnType<typeof postSoundboardPlay>>;
		try {
			response = await postSoundboardPlay(channelId, request);
		} catch (error) {
			if (toSoundboardError(error).code !== SoundboardErrorCodes.PLAY_IN_PROGRESS) throw error;
			await wait(IN_PROGRESS_RETRY_DELAY_MS);
			response = await postSoundboardPlay(channelId, request);
		}
		const fresh = SoundboardServerClock.serverNow() - response.issued_at < SOUNDBOARD_PLAY_MAX_AGE_MS;
		if (response.duplicate && !fresh) return 'skipped';
		const ring = Users.currentUserId ? trackSpeakingPlay(Users.currentUserId) : null;
		await SoundboardPlaybackEngine.play({
			hash: sound.hash,
			url: response.url,
			issuedAt: response.issued_at,
			playId,
			isCurrent,
			onStarted: ring?.onStarted,
			onEnded: ring?.onEnded,
		});
		return 'played';
	} catch (error) {
		const {code, status} = toSoundboardError(error);
		logger.debug('Soundboard play failed', {play_id: playId, code, status});
		if (code === SoundboardErrorCodes.NOT_IN_CALL) showError(SOUNDBOARD_JOIN_CALL_DESCRIPTOR);
		else if (code === SoundboardErrorCodes.DEAFENED) showError(SOUNDBOARD_DEAFENED_DESCRIPTOR);
		else if (code === SoundboardErrorCodes.MISSING_PERMISSION) showError(SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR);
		else if (code === SoundboardErrorCodes.MUTED) showError(SOUNDBOARD_MUTED_DESCRIPTOR);
		else if (code === SoundboardErrorCodes.TIMED_OUT) showError(SOUNDBOARD_TIMED_OUT_DESCRIPTOR);
		else if (code === SoundboardErrorCodes.PERSONAL_DISABLED) {
			if (isCurrent()) SoundboardPickerState.disablePersonal();
			showError(SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR);
		} else if (code === SoundboardErrorCodes.EXTERNAL_DISABLED) {
			showError(SOUNDBOARD_EXTERNAL_NOT_ALLOWED_ERROR_DESCRIPTOR);
		} else if (code === SoundboardErrorCodes.SOUND_BLOCKED) {
			showError(SOUNDBOARD_SOUND_BLOCKED_ERROR_DESCRIPTOR);
		} else if (status === 429 || code === 'RATE_LIMITED') showError(SOUNDBOARD_RATE_LIMITED_DESCRIPTOR);
		else showError(SOUNDBOARD_PLAY_FAILED_DESCRIPTOR);
		const notPlayable =
			code === SoundboardErrorCodes.SOUND_NOT_PLAYABLE ||
			code === SoundboardErrorCodes.EXTERNAL_DISABLED ||
			code === SoundboardErrorCodes.SOUND_BLOCKED;
		return notPlayable ? 'not_playable' : 'failed';
	}
}
