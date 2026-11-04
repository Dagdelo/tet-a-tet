// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {describe, expect, expectTypeOf, it} from 'vitest';
import {
	SOUNDBOARD_MAX_AUDIO_BYTES,
	SOUNDBOARD_MAX_BASE64_CHARS,
	SOUNDBOARD_POLICY_DEFAULTS,
	SoundboardErrorCodes,
} from './SoundboardConstants';
import {
	SoundboardEvictRequest,
	SoundboardGuildSoundListResponse,
	type SoundboardGuildSoundParams,
	SoundboardGuildSoundUpdateRequest,
	SoundboardPickerResponse,
	SoundboardPlayRequest,
	SoundboardPolicy,
	SoundboardPolicyUpdateRequest,
	SoundboardSoundCreateRequest,
	SoundboardSoundPlayEvent,
	SoundboardSoundUpdateRequest,
} from './SoundboardSchemas';

describe('soundboard contracts', () => {
	it('validates policy defaults and integer bounds', () => {
		expect(SoundboardPolicy.parse(SOUNDBOARD_POLICY_DEFAULTS)).toEqual(SOUNDBOARD_POLICY_DEFAULTS);
		for (const cooldown_s of [-1, 61, 1.5]) {
			expect(SoundboardPolicy.safeParse({...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s}).success).toBe(false);
		}
		for (const channel_limit_per_min of [0, 31, 1.5]) {
			expect(SoundboardPolicy.safeParse({...SOUNDBOARD_POLICY_DEFAULTS, channel_limit_per_min}).success).toBe(false);
		}
	});

	it('parses picker responses with or without personal_allowed', () => {
		const picker = {server_time: 0, pinned: [], trending: [], defaults: [], favorites: [], personal: []};
		expect(SoundboardPickerResponse.parse(picker)).toEqual(picker);
		expect(SoundboardPickerResponse.parse({...picker, personal_allowed: false})).toEqual({
			...picker,
			personal_allowed: false,
		});
	});

	it('preserves all error codes', () => {
		expect(SoundboardErrorCodes).toEqual({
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
			MAX_DEFAULTS: 'MAX_SOUNDBOARD_DEFAULTS',
			POLICY_BUSY: 'SOUNDBOARD_POLICY_BUSY',
		});
	});

	it('validates guild sound updates and parameters', () => {
		expectTypeOf<SoundboardGuildSoundParams['guild_id']>().toEqualTypeOf<bigint>();
		for (const update of [{name: 'Hello'}, {emoji: null}, {is_default: false}]) {
			expect(SoundboardGuildSoundUpdateRequest.safeParse(update).success).toBe(true);
		}
		for (const update of [{}, {name: 'a'.repeat(33)}, {is_default: 'yes'}]) {
			expect(SoundboardGuildSoundUpdateRequest.safeParse(update).success).toBe(false);
		}
	});

	it('validates partial policy updates', () => {
		for (const update of [{cooldown_s: 0}, {allow_external: false}]) {
			expect(SoundboardPolicyUpdateRequest.safeParse(update).success).toBe(true);
		}
		for (const update of [{}, {cooldown_s: 61}, {channel_limit_per_min: 0}, {cooldown_s: 1.5}]) {
			expect(SoundboardPolicyUpdateRequest.safeParse(update).success).toBe(false);
		}
	});

	it('parses a guild sound list with URLs', () => {
		const response = {
			server_time: 0,
			sounds: [
				{
					id: '1300000000000000001',
					name: 'Hello',
					emoji: null,
					owner_kind: 'guild',
					owner_id: '1300000000000000002',
					creator_id: '1300000000000000003',
					hash: 'a'.repeat(64),
					duration_ms: 1000,
					size_bytes: 100,
					is_default: true,
					created_at: '2026-01-01T00:00:00Z',
					url: 'https://example.com/sound.wav',
					url_expires_at: 300000,
				},
			],
		};
		expect(SoundboardGuildSoundListResponse.parse(response)).toEqual(response);
	});

	it('sets the base64 cap from the audio byte limit', () => {
		expect(SOUNDBOARD_MAX_BASE64_CHARS).toBe(4 * Math.ceil(SOUNDBOARD_MAX_AUDIO_BYTES / 3));
	});

	it('validates play IDs and keeps the sound ID as a wire string', () => {
		expectTypeOf<SoundboardPlayRequest['sound_id']>().toEqualTypeOf<string>();
		const request = {sound_id: '1300000000000000001', connection_id: 'connection', play_id: randomUUID()};
		expect(SoundboardPlayRequest.safeParse(request).success).toBe(true);
		for (const play_id of ['a'.repeat(15), 'a'.repeat(65), `${'a'.repeat(15)}_`]) {
			expect(SoundboardPlayRequest.safeParse({...request, play_id}).success).toBe(false);
		}
	});

	it('rejects an empty update', () => {
		expect(SoundboardSoundUpdateRequest.safeParse({}).success).toBe(false);
	});

	it('parses a full play event', () => {
		const event = {
			play_id: randomUUID(),
			issued_at: 1767225600000,
			channel_id: '1300000000000000001',
			guild_id: null,
			sender_id: '1300000000000000002',
			sound: {
				id: '1300000000000000003',
				name: 'Hello',
				hash: 'a'.repeat(64),
				duration_ms: 1000,
				owner_kind: 'user',
				owner_id: '1300000000000000002',
			},
			url: 'https://example.com/sound.wav',
			url_expires_at: 1767225900000,
		};
		expect(SoundboardSoundPlayEvent.parse(event)).toEqual(event);
	});

	it('rejects audio above the base64 cap', () => {
		expect(
			SoundboardSoundCreateRequest.safeParse({name: 'Hello', audio: 'A'.repeat(SOUNDBOARD_MAX_BASE64_CHARS + 4)})
				.success,
		).toBe(false);
	});

	it('requires at least one hash or sound ID to evict', () => {
		expect(SoundboardEvictRequest.safeParse({hashes: [], sound_ids: []}).success).toBe(false);
		expect(SoundboardEvictRequest.safeParse({hashes: ['a'.repeat(64)], sound_ids: []}).success).toBe(true);
		expect(SoundboardEvictRequest.safeParse({hashes: [], sound_ids: ['1300000000000000001']}).success).toBe(true);
	});
});
