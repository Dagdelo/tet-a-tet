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
	UNKNOWN_GUILD: 'SOUNDBOARD_UNKNOWN_GUILD',
	// Deprecated in v1.4.3: never enforced or sent.
	MAX_DEFAULTS: 'MAX_SOUNDBOARD_DEFAULTS',
	POLICY_BUSY: 'SOUNDBOARD_POLICY_BUSY',
	MAX_FAVORITES: 'MAX_SOUNDBOARD_FAVORITES',
	MAX_BLOCKS: 'MAX_SOUNDBOARD_BLOCKS',
	EXTERNAL_DISABLED: 'SOUNDBOARD_EXTERNAL_DISABLED',
	SOUND_BLOCKED: 'SOUNDBOARD_SOUND_BLOCKED',
	INVALID_PIN: 'SOUNDBOARD_INVALID_PIN',
	STATE_BUSY: 'SOUNDBOARD_STATE_BUSY',
	REPORT_NOT_ALLOWED: 'SOUNDBOARD_REPORT_NOT_ALLOWED',
	SUGGESTIONS_DISABLED: 'SOUNDBOARD_SUGGESTIONS_DISABLED',
	MAX_SUGGESTIONS: 'MAX_SOUNDBOARD_SUGGESTIONS',
	SUGGESTION_NOT_NEEDED: 'SOUNDBOARD_SUGGESTION_NOT_NEEDED',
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
	allow_suggestions: false,
} as const;
export const SOUNDBOARD_MIN_COOLDOWN_SECONDS = 0;
export const SOUNDBOARD_MAX_COOLDOWN_SECONDS = 60;
export const SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE = 1;
export const SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE = 30;
export const SOUNDBOARD_PERMISSION_BACKFILL_NAME = 'soundboard_perm';

export const SOUNDBOARD_MAX_GUILD_SOUNDS = 100;
// Deprecated in v1.4.3: never enforced or sent.
export const SOUNDBOARD_MAX_DEFAULT_SOUNDS = 16;
export const SOUNDBOARD_POLICY_LOCK_TTL_SECONDS = 10;
export type SoundboardManagePermission = 'CREATE_EXPRESSIONS' | 'MANAGE_EXPRESSIONS' | 'MANAGE_GUILD';

export const SOUNDBOARD_MAX_FAVORITES = 100;
export const SOUNDBOARD_MAX_PINS = 10; // per scope
export const SOUNDBOARD_MIN_VOLUME = 0;
export const SOUNDBOARD_MAX_VOLUME = 200;
export const SOUNDBOARD_MAX_BLOCKS_PER_GUILD = 1_000;
export const SOUNDBOARD_RECENT_EXTERNAL_LIMIT = 50;
export const SOUNDBOARD_TRENDING_BUCKET_MS = 3_600_000;
export const SOUNDBOARD_TRENDING_WINDOW_BUCKETS = 168;
export const SOUNDBOARD_TRENDING_TTL_SECONDS = 691_200;
export const SOUNDBOARD_TRENDING_CACHE_MS = 60_000;
// Deprecated in v1.4.3: never enforced or sent.
export const SOUNDBOARD_TRENDING_LIMIT = 10;
export const SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS = 10;
export const SOUNDBOARD_RECENT_EXTERNAL_MAX_AGE_MS = 691_200_000;
export const SOUNDBOARD_DELETE_FAVORITE_CLEANUP_LIMIT = 50;
export const SOUNDBOARD_REFERENCE_SCAN_PAGE_SIZE = 500;

export const SOUNDBOARD_REPORT_PIN_DAYS = 30;
export const SOUNDBOARD_REPORT_SCAN_PAGE_SIZE = 500;
export const SOUNDBOARD_REPORT_WRITE_ATTEMPTS = 3;
export const SOUNDBOARD_REPORT_UNLINKED_GRACE_MINUTES = 10;
export const SOUNDBOARD_RECENTLY_HEARD_LIMIT = 20;
export const SoundboardReportEvidenceStates = ['pending', 'copied', 'lost', 'cleared'] as const;
export type SoundboardReportEvidenceState = (typeof SoundboardReportEvidenceStates)[number];

export const SOUNDBOARD_MAX_PENDING_SUGGESTIONS = 20;
export const SOUNDBOARD_MAX_PENDING_SUGGESTIONS_PER_MEMBER = 3;
export const SOUNDBOARD_SUGGESTION_REASON_MAX_LENGTH = 200;
export const SOUNDBOARD_SUGGESTION_HISTORY_DAYS = 30;
export const SoundboardSuggestionStatuses = ['pending', 'approved', 'rejected', 'withdrawn'] as const;
export type SoundboardSuggestionStatus = (typeof SoundboardSuggestionStatuses)[number];
export type SoundboardSuggestionLimitScope = 'member' | 'community';

export const SOUNDBOARD_DM_PIN_SCOPE = 'dm' as const;
export const SOUNDBOARD_RECENT_PLAYS_LIMIT = 100;
export const SOUNDBOARD_RECENT_PLAYS_MAX_AGE_MS = 2_592_000_000;
export const SOUNDBOARD_RECENT_PLAYS_TTL_SECONDS = 2_592_000;
export const SoundboardPickerSorts = ['recent', 'trending'] as const;
export type SoundboardPickerSort = (typeof SoundboardPickerSorts)[number];
