// SPDX-License-Identifier: AGPL-3.0-or-later

import {UserPartialResponse} from '@fluxer/schema/src/domains/user/UserResponseSchemas';
import {createStringType, SnowflakeStringType, SnowflakeType} from '@fluxer/schema/src/primitives/SchemaPrimitives';
import {z} from 'zod';
import {
	SOUNDBOARD_EMOJI_MAX_LENGTH,
	SOUNDBOARD_NAME_MAX_LENGTH,
	SOUNDBOARD_SUGGESTION_REASON_MAX_LENGTH,
	SoundboardSuggestionStatuses,
} from './SoundboardConstants';
import {SoundboardSoundCreateRequest, SoundboardSoundEntry} from './SoundboardSchemas';

export const SoundboardSuggestionStatus = z.enum(SoundboardSuggestionStatuses);
export const SoundboardSuggestionEntry = z.object({
	sound: SoundboardSoundEntry,
	status: SoundboardSuggestionStatus,
	suggested_at: z.iso.datetime(),
	reviewed_by: SnowflakeStringType.nullable(),
	reviewed_at: z.iso.datetime().nullable(),
	reason: z.string().nullable(),
});
export const SoundboardSuggestionListResponse = z.object({
	server_time: z.number().int().nonnegative(),
	suggestions: z.array(SoundboardSuggestionEntry),
	users: z.array(UserPartialResponse),
});
export const SoundboardSuggestionCreateRequest = SoundboardSoundCreateRequest.extend({channel_id: SnowflakeType});
export const SoundboardSuggestionParams = z.object({guild_id: SnowflakeType, sound_id: SnowflakeType});
export const SoundboardSuggestionApproveRequest = z.object({
	name: createStringType(1, SOUNDBOARD_NAME_MAX_LENGTH).optional(),
	emoji: z.string().min(1).max(SOUNDBOARD_EMOJI_MAX_LENGTH).nullable().optional(),
	is_default: z.boolean().optional(), // deprecated: accepted and ignored from v1.4.3
});
export const SoundboardSuggestionRejectRequest = z.object({
	reason: createStringType(1, SOUNDBOARD_SUGGESTION_REASON_MAX_LENGTH).optional(),
});

export type SoundboardSuggestionStatus = z.infer<typeof SoundboardSuggestionStatus>;
export type SoundboardSuggestionEntry = z.infer<typeof SoundboardSuggestionEntry>;
export type SoundboardSuggestionListResponse = z.infer<typeof SoundboardSuggestionListResponse>;
export type SoundboardSuggestionCreateRequest = z.infer<typeof SoundboardSuggestionCreateRequest>;
export type SoundboardSuggestionParams = z.infer<typeof SoundboardSuggestionParams>;
export type SoundboardSuggestionApproveRequest = z.infer<typeof SoundboardSuggestionApproveRequest>;
export type SoundboardSuggestionRejectRequest = z.infer<typeof SoundboardSuggestionRejectRequest>;
