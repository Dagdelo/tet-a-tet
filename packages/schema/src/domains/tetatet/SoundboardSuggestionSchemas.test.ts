// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, expectTypeOf, it} from 'vitest';
import {SoundboardSuggestionStatuses} from './SoundboardConstants';
import {SoundboardSoundCreateRequest} from './SoundboardSchemas';
import {
	SoundboardSuggestionApproveRequest,
	SoundboardSuggestionCreateRequest,
	SoundboardSuggestionEntry,
	SoundboardSuggestionListResponse,
	type SoundboardSuggestionParams,
	SoundboardSuggestionRejectRequest,
} from './SoundboardSuggestionSchemas';

describe('soundboard suggestion contracts', () => {
	const sound = {
		id: '123',
		name: 'Hello',
		emoji: null,
		owner_kind: 'guild',
		owner_id: '456',
		creator_id: '789',
		hash: 'a'.repeat(64),
		duration_ms: 1000,
		size_bytes: 100,
		is_default: false,
		created_at: '2026-01-01T00:00:00Z',
	};
	const entry = {sound, suggested_at: sound.created_at, reviewed_by: null, reviewed_at: null, reason: null};

	it('parses every status with or without a URL', () => {
		for (const status of SoundboardSuggestionStatuses) {
			for (const value of [entry, {...entry, sound: {...sound, url: 'https://example.com/sound.wav'}}]) {
				expect(SoundboardSuggestionEntry.parse({...value, status})).toEqual({...value, status});
			}
		}
		expect(SoundboardSuggestionEntry.safeParse({...entry, status: 'unknown'}).success).toBe(false);
	});

	it('requires users in list responses', () => {
		const response = {server_time: 0, suggestions: [{...entry, status: 'pending'}], users: []};
		expect(SoundboardSuggestionListResponse.parse(response)).toEqual(response);
		const {users: _, ...withoutUsers} = response;
		expect(SoundboardSuggestionListResponse.safeParse(withoutUsers).success).toBe(false);
	});

	it('requires a channel and applies the sound creation constraints', () => {
		const request = {name: 'Hello', audio: 'YQ=='};
		expect(SoundboardSoundCreateRequest.safeParse(request).success).toBe(true);
		expect(SoundboardSuggestionCreateRequest.safeParse(request).success).toBe(false);
		expect(SoundboardSuggestionCreateRequest.parse({...request, channel_id: '123'})).toEqual({
			...request,
			channel_id: 123n,
		});
		for (const invalid of [
			{...request, name: 'a'.repeat(33)},
			{...request, audio: '!'},
		]) {
			expect(SoundboardSoundCreateRequest.safeParse(invalid).success).toBe(false);
			expect(SoundboardSuggestionCreateRequest.safeParse({...invalid, channel_id: '123'}).success).toBe(false);
		}
		expect(SoundboardSuggestionCreateRequest.safeParse({...request, channel_id: 'invalid'}).success).toBe(false);
		expectTypeOf<SoundboardSuggestionParams['sound_id']>().toEqualTypeOf<bigint>();
	});

	it('validates optional approval changes and rejection reasons', () => {
		expect(SoundboardSuggestionApproveRequest.parse({})).toEqual({});
		expect(SoundboardSuggestionApproveRequest.safeParse({name: 'a'.repeat(33)}).success).toBe(false);
		expect(SoundboardSuggestionRejectRequest.parse({})).toEqual({});
		expect(SoundboardSuggestionRejectRequest.safeParse({reason: 'a'.repeat(200)}).success).toBe(true);
		expect(SoundboardSuggestionRejectRequest.safeParse({reason: 'a'.repeat(201)}).success).toBe(false);
	});
});
