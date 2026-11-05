// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MAX_COOLDOWN_SECONDS,
	SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MIN_COOLDOWN_SECONDS,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {
	SoundboardPolicy,
	SoundboardPolicyUpdateRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

export interface SoundboardPolicyDraft {
	cooldown_s: number;
	channel_limit_per_min: number;
	allow_personal: boolean;
	allow_external: boolean;
	allow_suggestions: boolean;
}

export interface SoundboardPolicyDraftErrors {
	cooldown_s?: 'invalid';
	channel_limit_per_min?: 'invalid';
}

function isIntegerInRange(value: number, min: number, max: number): boolean {
	return Number.isInteger(value) && value >= min && value <= max;
}

export function validatePolicyDraft(draft: SoundboardPolicyDraft): SoundboardPolicyDraftErrors {
	const errors: SoundboardPolicyDraftErrors = {};
	if (!isIntegerInRange(draft.cooldown_s, SOUNDBOARD_MIN_COOLDOWN_SECONDS, SOUNDBOARD_MAX_COOLDOWN_SECONDS)) {
		errors.cooldown_s = 'invalid';
	}
	if (
		!isIntegerInRange(
			draft.channel_limit_per_min,
			SOUNDBOARD_MIN_CHANNEL_PLAYS_PER_MINUTE,
			SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE,
		)
	) {
		errors.channel_limit_per_min = 'invalid';
	}
	return errors;
}

export function draftFromPolicy(policy: SoundboardPolicy): SoundboardPolicyDraft {
	return {
		cooldown_s: policy.cooldown_s,
		channel_limit_per_min: policy.channel_limit_per_min,
		allow_personal: policy.allow_personal,
		allow_external: policy.allow_external,
		allow_suggestions: policy.allow_suggestions,
	};
}

export function isPolicyDirty(saved: SoundboardPolicyDraft, draft: SoundboardPolicyDraft): boolean {
	return (
		saved.cooldown_s !== draft.cooldown_s ||
		saved.channel_limit_per_min !== draft.channel_limit_per_min ||
		saved.allow_personal !== draft.allow_personal ||
		saved.allow_external !== draft.allow_external ||
		saved.allow_suggestions !== draft.allow_suggestions
	);
}

export function toPolicyUpdate(
	saved: SoundboardPolicyDraft,
	draft: SoundboardPolicyDraft,
): SoundboardPolicyUpdateRequest {
	const update: SoundboardPolicyUpdateRequest = {};
	if (saved.cooldown_s !== draft.cooldown_s) update.cooldown_s = draft.cooldown_s;
	if (saved.channel_limit_per_min !== draft.channel_limit_per_min) {
		update.channel_limit_per_min = draft.channel_limit_per_min;
	}
	if (saved.allow_personal !== draft.allow_personal) update.allow_personal = draft.allow_personal;
	if (saved.allow_external !== draft.allow_external) update.allow_external = draft.allow_external;
	if (saved.allow_suggestions !== draft.allow_suggestions) update.allow_suggestions = draft.allow_suggestions;
	return update;
}
