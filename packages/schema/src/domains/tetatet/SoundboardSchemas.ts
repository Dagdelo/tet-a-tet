// SPDX-License-Identifier: AGPL-3.0-or-later

import {ReportFlowAnswerFields} from '@fluxer/schema/src/domains/report/ReportFlowSchemas';
import {UserPartialResponse} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {createBase64StringType} from '@fluxer/schema/src/primitives/FileValidators';
import {createStringType, SnowflakeStringType, SnowflakeType} from '@fluxer/schema/src/primitives/SchemaPrimitives';
import {z} from 'zod';
import {
	SOUNDBOARD_DM_PIN_SCOPE,
	SOUNDBOARD_EMOJI_MAX_LENGTH,
	SOUNDBOARD_MAX_AUDIO_BYTES,
	SOUNDBOARD_MAX_BASE64_CHARS,
	SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MAX_COOLDOWN_SECONDS,
	SOUNDBOARD_MAX_DURATION_MS,
	SOUNDBOARD_MAX_GUILD_SOUNDS,
	SOUNDBOARD_MAX_PINS,
	SOUNDBOARD_MAX_VOLUME,
	SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MIN_COOLDOWN_SECONDS,
	SOUNDBOARD_MIN_DURATION_MS,
	SOUNDBOARD_MIN_VOLUME,
	SOUNDBOARD_NAME_MAX_LENGTH,
	SOUNDBOARD_PLAY_ID_PATTERN,
	SOUNDBOARD_RECENT_PLAYS_LIMIT,
} from './SoundboardConstants';

const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
const UnixMs = z.number().int().nonnegative();

export const SoundboardOwnerKind = z.enum(['user', 'guild']);
export const SoundboardSoundEntry = z.object({
	id: SnowflakeStringType,
	name: z.string(),
	emoji: z.string().nullable(),
	owner_kind: SoundboardOwnerKind,
	owner_id: SnowflakeStringType,
	creator_id: SnowflakeStringType,
	hash: Sha256Hex,
	duration_ms: z.number().int().min(SOUNDBOARD_MIN_DURATION_MS).max(SOUNDBOARD_MAX_DURATION_MS),
	size_bytes: z.number().int().min(1).max(SOUNDBOARD_MAX_AUDIO_BYTES),
	is_default: z.boolean(), // deprecated: always false from v1.4.3
	created_at: z.iso.datetime(),
	url: z.url().optional(), // present when the viewer may play or preview it
	url_expires_at: UnixMs.optional(), // ms; equals ex * 1000 in the URL
});
export const SoundboardPinScope = z.union([z.literal(SOUNDBOARD_DM_PIN_SCOPE), SnowflakeStringType]);
export const SoundboardSoundRef = z.object({
	// 'default' and 'trending' are legacy kinds: accepted on input, stored as 'community'.
	kind: z.enum(['personal', 'favorite', 'community', 'default', 'trending']),
	id: SnowflakeStringType,
});
export const SoundboardMeResponse = z.object({
	epoch: z.string().max(64).optional(),
	revision: z.number().int().nonnegative().optional(),
	server_time: UnixMs,
	sounds: z.array(SoundboardSoundEntry), // caller's live personal sounds, each with url
	favorites: z.array(SoundboardSoundEntry), // [] in Slice 1
	pins: z.array(SoundboardSoundRef.nullable()).max(10), // deprecated: per-scope pins come from the picker
	volume: z.number().int().min(0).max(200), // 100 in Slice 1
});
export const SoundboardSoundCreateRequest = z.object({
	name: createStringType(1, SOUNDBOARD_NAME_MAX_LENGTH),
	emoji: z.string().min(1).max(SOUNDBOARD_EMOJI_MAX_LENGTH).nullish(),
	audio: createBase64StringType(1, SOUNDBOARD_MAX_BASE64_CHARS),
});
export const SoundboardSoundUpdateRequest = z
	.object({
		name: createStringType(1, SOUNDBOARD_NAME_MAX_LENGTH).optional(),
		emoji: z.string().min(1).max(SOUNDBOARD_EMOJI_MAX_LENGTH).nullable().optional(),
	})
	.refine((value) => value.name !== undefined || value.emoji !== undefined, {message: 'Nothing to update'});
export const SoundboardSoundIdParam = z.object({sound_id: SnowflakeType});
export const SoundboardPickerPlayCount = z.object({
	id: SnowflakeStringType,
	count: z.number().int().positive(),
	last_played_at: UnixMs,
});
export const SoundboardPickerRecentPlay = z.object({id: SnowflakeStringType, last_played_at: UnixMs});
export const SoundboardPickerResponse = z.object({
	server_time: UnixMs,
	scope: SoundboardPinScope,
	pin_slots: z.array(SoundboardSoundRef.nullable()).max(SOUNDBOARD_MAX_PINS),
	pin_version: z.number().int().nonnegative(),
	pinned: z.array(SoundboardSoundEntry),
	community: z.array(SoundboardSoundEntry).max(SOUNDBOARD_MAX_GUILD_SOUNDS),
	favorites: z.array(SoundboardSoundEntry),
	personal: z.array(SoundboardSoundEntry),
	recent: z.array(SoundboardPickerRecentPlay).max(SOUNDBOARD_RECENT_PLAYS_LIMIT),
	play_counts: z.array(SoundboardPickerPlayCount),
	trending: z.array(SoundboardSoundEntry).max(0), // deprecated: always [] from v1.4.3
	defaults: z.array(SoundboardSoundEntry).max(0), // deprecated: always [] from v1.4.3
	personal_allowed: z.boolean().optional(),
	suggestions_allowed: z.boolean().optional(),
});
export const SoundboardPlayRequest = z.object({
	sound_id: SnowflakeStringType, // string on the wire; the server converts with BigInt()
	connection_id: z.string().min(1).max(128),
	play_id: z.string().regex(SOUNDBOARD_PLAY_ID_PATTERN),
});
export const SoundboardPlayResponse = z.object({
	play_id: z.string(),
	issued_at: UnixMs,
	server_time: UnixMs,
	url: z.url(), // signed for the sender
	url_expires_at: UnixMs,
	duplicate: z.boolean(),
});
export const SoundboardSoundPlayEvent = z.object({
	play_id: z.string(),
	issued_at: UnixMs,
	channel_id: SnowflakeStringType,
	guild_id: SnowflakeStringType.nullable(), // null in Slice 1
	sender_id: SnowflakeStringType,
	sound: z.object({
		id: SnowflakeStringType,
		name: z.string(),
		hash: Sha256Hex,
		duration_ms: z.number().int(),
		owner_kind: SoundboardOwnerKind,
		owner_id: SnowflakeStringType,
	}),
	url: z.url(), // signed for the recipient
	url_expires_at: UnixMs,
});
export const SoundboardEvictRequest = z
	.object({
		hashes: z.array(Sha256Hex).max(100), // object cache entries to drop
		sound_ids: z.array(z.string().regex(/^[0-9]{1,20}$/)).max(100), // tombstones to cache
	})
	.refine((value) => value.hashes.length + value.sound_ids.length > 0, {message: 'Nothing to evict'});

export const SoundboardPolicy = z.object({
	cooldown_s: z.number().int().min(SOUNDBOARD_MIN_COOLDOWN_SECONDS).max(SOUNDBOARD_MAX_COOLDOWN_SECONDS),
	channel_limit_per_min: z
		.number()
		.int()
		.min(SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE)
		.max(SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE),
	allow_personal: z.boolean(),
	allow_external: z.boolean(),
	allow_suggestions: z.boolean(),
});

export const SoundboardGuildSoundParams = z.object({guild_id: SnowflakeType, sound_id: SnowflakeType});
export const SoundboardGuildSoundUpdateRequest = z
	.object({
		name: createStringType(1, SOUNDBOARD_NAME_MAX_LENGTH).optional(),
		emoji: z.string().min(1).max(SOUNDBOARD_EMOJI_MAX_LENGTH).nullable().optional(),
		is_default: z.boolean().optional(), // deprecated: accepted and ignored from v1.4.3
	})
	.refine((v) => v.name !== undefined || v.emoji !== undefined || v.is_default !== undefined, {
		message: 'Nothing to update',
	});
export const SoundboardGuildSoundListResponse = z.object({
	server_time: UnixMs,
	sounds: z.array(SoundboardSoundEntry),
});
export const SoundboardPolicyUpdateRequest = SoundboardPolicy.partial().refine(
	(v) => Object.values(v).some((value) => value !== undefined),
	{message: 'Nothing to update'},
);

export const SoundboardPinsUpdateRequest = z
	.object({scope: SoundboardPinScope, slots: z.array(SoundboardSoundRef.nullable()).max(SOUNDBOARD_MAX_PINS)})
	.refine(
		(v) => {
			const ids = v.slots.filter((slot) => slot !== null).map((slot) => slot.id);
			return new Set(ids).size === ids.length;
		},
		{message: 'A sound can be pinned once'},
	);
export const SoundboardSettingsUpdateRequest = z.object({
	volume: z.number().int().min(SOUNDBOARD_MIN_VOLUME).max(SOUNDBOARD_MAX_VOLUME),
});
export const SoundboardUserState = z.object({
	epoch: z.string().max(64),
	revision: z.number().int().nonnegative(),
	favorites: z.array(SoundboardSoundEntry),
	pins: z.array(SoundboardSoundRef.nullable()).max(SOUNDBOARD_MAX_PINS), // deprecated: per-scope pins come from the picker
	volume: z.number().int().min(SOUNDBOARD_MIN_VOLUME).max(SOUNDBOARD_MAX_VOLUME),
});
export const SoundboardPinsUpdateResponse = SoundboardUserState.extend({
	scope: SoundboardPinScope,
	slots: z.array(SoundboardSoundRef.nullable()).max(SOUNDBOARD_MAX_PINS),
	pin_version: z.number().int().positive(),
});
export const SoundboardUserUpdateEvent = SoundboardUserState;
export const SoundboardBlockParams = z.object({guild_id: SnowflakeType, sound_id: SnowflakeType});
export const SoundboardBlockEntry = z.object({
	sound_id: SnowflakeStringType,
	name: z.string(),
	owner_id: SnowflakeStringType,
	blocked_by: SnowflakeStringType,
	blocked_at: z.iso.datetime(),
});
export const SoundboardExternalPlayEntry = z.object({
	sound_id: SnowflakeStringType,
	name: z.string(),
	emoji: z.string().nullable(),
	owner_id: SnowflakeStringType,
	duration_ms: z.number().int(),
	last_played_at: UnixMs,
	last_sender: UserPartialResponse.nullable(),
	blocked: z.boolean(),
});
export const SoundboardBlocksResponse = z.object({
	server_time: UnixMs,
	blocked: z.array(SoundboardBlockEntry),
	recent_external: z.array(SoundboardExternalPlayEntry),
});

export const SoundboardReportRequest = z.object({
	...ReportFlowAnswerFields,
	channel_id: SnowflakeStringType.optional(),
});
export const SoundboardReportTargetQuery = z.object({channel_id: SnowflakeStringType.optional()});
export const SoundboardReportTarget = z.object({
	sound: z.object({
		id: SnowflakeStringType,
		name: z.string(),
		owner_kind: SoundboardOwnerKind,
		owner_id: SnowflakeStringType,
		deleted: z.boolean(),
	}),
	reported_user: UserPartialResponse,
});

export type SoundboardReportRequest = z.infer<typeof SoundboardReportRequest>;
export type SoundboardReportTargetQuery = z.infer<typeof SoundboardReportTargetQuery>;
export type SoundboardReportTarget = z.infer<typeof SoundboardReportTarget>;

export type SoundboardPinsUpdateResponse = z.infer<typeof SoundboardPinsUpdateResponse>;
export type SoundboardPinsUpdateRequest = z.infer<typeof SoundboardPinsUpdateRequest>;
export type SoundboardSettingsUpdateRequest = z.infer<typeof SoundboardSettingsUpdateRequest>;
export type SoundboardUserState = z.infer<typeof SoundboardUserState>;
export type SoundboardUserUpdateEvent = z.infer<typeof SoundboardUserUpdateEvent>;
export type SoundboardBlockParams = z.infer<typeof SoundboardBlockParams>;
export type SoundboardBlockEntry = z.infer<typeof SoundboardBlockEntry>;
export type SoundboardExternalPlayEntry = z.infer<typeof SoundboardExternalPlayEntry>;
export type SoundboardBlocksResponse = z.infer<typeof SoundboardBlocksResponse>;
export type SoundboardGuildSoundParams = z.infer<typeof SoundboardGuildSoundParams>;
export type SoundboardGuildSoundUpdateRequest = z.infer<typeof SoundboardGuildSoundUpdateRequest>;
export type SoundboardGuildSoundListResponse = z.infer<typeof SoundboardGuildSoundListResponse>;
export type SoundboardPolicyUpdateRequest = z.infer<typeof SoundboardPolicyUpdateRequest>;
export type SoundboardPolicy = z.infer<typeof SoundboardPolicy>;
export type SoundboardOwnerKind = z.infer<typeof SoundboardOwnerKind>;
export type SoundboardSoundEntry = z.infer<typeof SoundboardSoundEntry>;
export type SoundboardPinScope = z.infer<typeof SoundboardPinScope>;
export type SoundboardSoundRef = z.infer<typeof SoundboardSoundRef>;
export type SoundboardMeResponse = z.infer<typeof SoundboardMeResponse>;
export type SoundboardSoundCreateRequest = z.infer<typeof SoundboardSoundCreateRequest>;
export type SoundboardSoundUpdateRequest = z.infer<typeof SoundboardSoundUpdateRequest>;
export type SoundboardSoundIdParam = z.infer<typeof SoundboardSoundIdParam>;
export type SoundboardPickerPlayCount = z.infer<typeof SoundboardPickerPlayCount>;
export type SoundboardPickerRecentPlay = z.infer<typeof SoundboardPickerRecentPlay>;
export type SoundboardPickerResponse = z.infer<typeof SoundboardPickerResponse>;
export type SoundboardPlayRequest = z.infer<typeof SoundboardPlayRequest>;
export type SoundboardPlayResponse = z.infer<typeof SoundboardPlayResponse>;
export type SoundboardSoundPlayEvent = z.infer<typeof SoundboardSoundPlayEvent>;
export type SoundboardEvictRequest = z.infer<typeof SoundboardEvictRequest>;
