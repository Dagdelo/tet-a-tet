// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SOUND_BUSY_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_APPROVE_FULL_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_GONE_ERROR_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {
	SoundboardSuggestionApproveRequest,
	SoundboardSuggestionEntry,
	SoundboardSuggestionRejectRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import type {MessageDescriptor} from '@lingui/core';

export const SUGGESTIONS_POLL_INTERVAL_MS = 60_000;

export interface SuggestionRowButtons {
	preview: boolean;
	approve: boolean;
	reject: boolean;
}

export interface ApproveDraft {
	name: string;
	emoji: string;
	isDefault: boolean;
}

export interface SuggestionErrorOutcome {
	message: MessageDescriptor;
	reload: boolean;
}

export function sortSuggestions(entries: ReadonlyArray<SoundboardSuggestionEntry>): Array<SoundboardSuggestionEntry> {
	return [...entries].sort((a, b) => {
		const diff = Date.parse(a.suggested_at) - Date.parse(b.suggested_at);
		if (diff !== 0) return diff;
		if (a.sound.id.length !== b.sound.id.length) return a.sound.id.length - b.sound.id.length;
		if (a.sound.id === b.sound.id) return 0;
		return a.sound.id < b.sound.id ? -1 : 1;
	});
}

export function getSuggestionRowButtons(p: {canReview: boolean; busy: boolean}): SuggestionRowButtons {
	return {preview: true, approve: p.canReview && !p.busy, reject: p.canReview && !p.busy};
}

export function showMakeDefaultSwitch(p: {canManage: boolean}): boolean {
	return p.canManage;
}

export function approveDraftFromSound(sound: SoundboardSoundEntry): ApproveDraft {
	return {name: sound.name, emoji: sound.emoji ?? '', isDefault: false};
}

export function isApproveDraftValid(draft: ApproveDraft): boolean {
	return draft.name.trim().length > 0;
}

export function buildApproveBody(
	sound: SoundboardSoundEntry,
	draft: ApproveDraft,
	canManage: boolean,
): SoundboardSuggestionApproveRequest {
	const body: SoundboardSuggestionApproveRequest = {};
	const name = draft.name.trim();
	if (name.length > 0 && name !== sound.name) body.name = name;
	const emoji = draft.emoji.trim();
	if (emoji !== (sound.emoji ?? '')) body.emoji = emoji.length > 0 ? emoji : null;
	if (canManage && draft.isDefault) body.is_default = true;
	return body;
}

export function buildRejectBody(reasonDraft: string): SoundboardSuggestionRejectRequest {
	const reason = reasonDraft.trim();
	return reason.length > 0 ? {reason} : {};
}

export function getSuggestionErrorOutcome(code: string | null): SuggestionErrorOutcome {
	switch (code) {
		case SoundboardErrorCodes.UNKNOWN_SOUND:
			return {message: SOUNDBOARD_SUGGESTION_GONE_ERROR_DESCRIPTOR, reload: true};
		case SoundboardErrorCodes.MAX_SOUNDS:
			return {message: SOUNDBOARD_SUGGESTION_APPROVE_FULL_ERROR_DESCRIPTOR, reload: false};
		case SoundboardErrorCodes.MAX_DEFAULTS:
			return {message: SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR, reload: false};
		case SoundboardErrorCodes.MISSING_PERMISSION:
			return {message: SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR, reload: false};
		case SoundboardErrorCodes.SOUND_BUSY:
			return {message: SOUNDBOARD_SOUND_BUSY_DESCRIPTOR, reload: false};
		default:
			return {message: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR, reload: false};
	}
}

export function shouldPollSuggestions(p: {canReview: boolean; focused: boolean}): boolean {
	return p.canReview && p.focused;
}

export interface SuggestionsRefresher {
	refresh: () => Promise<void>;
	afterMutation: () => Promise<void>;
}

/**
 * Orders pending-list loads against approve/reject mutations. A load that was
 * already in flight when a mutation succeeded may carry the reviewed row, so
 * after a mutation we wait for those loads to settle and then run a fresh one.
 * A load that finishes after a newer mutation is followed by another fresh load.
 */
export function createSuggestionsRefresher(load: () => Promise<void>): SuggestionsRefresher {
	let epoch = 0;
	const inFlight = new Set<Promise<void>>();

	const track = (): Promise<void> => {
		const request = load().finally(() => inFlight.delete(request));
		inFlight.add(request);
		return request;
	};

	const settleInFlight = async (): Promise<void> => {
		while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
	};

	let reloading: Promise<void> | null = null;

	const reloadUntilCurrent = (): Promise<void> => {
		if (reloading) return reloading;
		const run = async (): Promise<void> => {
			try {
				let seen: number;
				do {
					await settleInFlight();
					seen = epoch;
					await track();
				} while (seen !== epoch);
			} finally {
				reloading = null;
			}
		};
		reloading = run();
		return reloading;
	};

	return {
		refresh: async () => {
			const seen = epoch;
			await track();
			if (seen !== epoch) await reloadUntilCurrent();
		},
		afterMutation: async () => {
			epoch += 1;
			await reloadUntilCurrent();
		},
	};
}
