// SPDX-License-Identifier: AGPL-3.0-or-later

export const SOUNDBOARD_FEATURE_FLAG = 'feature_tetatet_soundboard' as const;
export const SOUNDBOARD_MAX_PERSONAL_SOUNDS = 100;
export const SOUNDBOARD_NAME_MAX_LENGTH = 32;
export const SOUNDBOARD_EMOJI_MAX_LENGTH = 32;
export const SOUNDBOARD_MAX_AUDIO_BYTES = 524_288; // 512 KiB decoded WAV
export const SOUNDBOARD_MAX_BASE64_CHARS = 699_052; // 4 * ceil(524_288 / 3)
export const SOUNDBOARD_UPLOAD_BODY_LIMIT_BYTES = 720_000;
export const SOUNDBOARD_MIN_DURATION_MS = 100;
export const SOUNDBOARD_MAX_DURATION_MS = 5_200;
export const SOUNDBOARD_MIN_SAMPLE_RATE = 8_000;
export const SOUNDBOARD_MAX_SAMPLE_RATE = 48_000;
export const SOUNDBOARD_DURATION_TOLERANCE_MS = 20; // header vs probe
export const SOUNDBOARD_URL_TTL_SECONDS = 300;
export const SOUNDBOARD_URL_PATH_PREFIX = '/tetatet-soundboard';
export const SOUNDBOARD_URL_KEY_LABEL = 'tetatet-soundboard-url-v1';
export const SOUNDBOARD_URL_SIGNATURE_VERSION = 'v1';
export const SOUNDBOARD_PLAY_ID_PATTERN = /^[A-Za-z0-9-]{16,64}$/;
export const SOUNDBOARD_PLAY_DEDUPE_SECONDS = 60;
export const SOUNDBOARD_PLAY_MAX_AGE_MS = 2_000; // client drop threshold
export const SOUNDBOARD_MEMBER_PLAYS_PER_MINUTE = 10;
export const SOUNDBOARD_DM_CHANNEL_PLAYS_PER_MINUTE = 30;
export const SOUNDBOARD_RETENTION_DAYS = 30;
export const SOUNDBOARD_DEFAULT_VOLUME = 100;
export const SoundboardGatewayEvents = {
	SOUND_PLAY: 'SOUNDBOARD_SOUND_PLAY',
	USER_UPDATE: 'SOUNDBOARD_USER_UPDATE',
} as const;
export const SoundboardErrorCodes = {
	DISABLED: 'SOUNDBOARD_DISABLED',
	INVALID_AUDIO: 'SOUNDBOARD_INVALID_AUDIO',
	MAX_SOUNDS: 'MAX_SOUNDBOARD_SOUNDS',
	UNKNOWN_SOUND: 'SOUNDBOARD_UNKNOWN_SOUND',
	UNKNOWN_CHANNEL: 'SOUNDBOARD_UNKNOWN_CHANNEL',
	CHANNEL_NOT_SUPPORTED: 'SOUNDBOARD_CHANNEL_NOT_SUPPORTED',
	NOT_IN_CALL: 'SOUNDBOARD_NOT_IN_CALL',
	DEAFENED: 'SOUNDBOARD_DEAFENED',
	SOUND_NOT_PLAYABLE: 'SOUNDBOARD_SOUND_NOT_PLAYABLE',
	PLAY_IN_PROGRESS: 'SOUNDBOARD_PLAY_IN_PROGRESS',
	SOUND_BUSY: 'SOUNDBOARD_SOUND_BUSY',
	UNAVAILABLE: 'SOUNDBOARD_UNAVAILABLE',
	MISSING_PERMISSION: 'SOUNDBOARD_MISSING_PERMISSION',
	MUTED: 'SOUNDBOARD_MUTED',
	TIMED_OUT: 'SOUNDBOARD_TIMED_OUT',
	PERSONAL_DISABLED: 'SOUNDBOARD_PERSONAL_DISABLED',
} as const;
export type SoundboardErrorCode = (typeof SoundboardErrorCodes)[keyof typeof SoundboardErrorCodes];
export type SoundboardInvalidAudioReason = 'size' | 'format' | 'duration' | 'decode';
export type SoundboardMissingPermission = 'USE_SOUNDBOARD' | 'SPEAK';
export type SoundboardMutedReason = 'mute' | 'suppress';

export const SOUNDBOARD_POLICY_DEFAULTS = {
	cooldown_s: 3,
	channel_limit_per_min: 30,
	allow_personal: true,
	allow_external: true,
} as const;
export const SOUNDBOARD_MIN_COOLDOWN_SECONDS = 0;
export const SOUNDBOARD_MAX_COOLDOWN_SECONDS = 60;
export const SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE = 1;
export const SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE = 30;
export const SOUNDBOARD_PERMISSION_BACKFILL_NAME = 'soundboard_perm';
