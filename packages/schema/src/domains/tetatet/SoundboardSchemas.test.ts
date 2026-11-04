// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {describe, expect, expectTypeOf, it} from 'vitest';
import {SOUNDBOARD_MAX_AUDIO_BYTES, SOUNDBOARD_MAX_BASE64_CHARS} from './SoundboardConstants';
import {
	SoundboardEvictRequest,
	SoundboardPlayRequest,
	SoundboardSoundCreateRequest,
	SoundboardSoundPlayEvent,
	SoundboardSoundUpdateRequest,
} from './SoundboardSchemas';

describe('soundboard contracts', () => {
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
