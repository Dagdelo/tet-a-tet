// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {describe, expect, expectTypeOf, it} from 'vitest';
import {
	SOUNDBOARD_MAX_AUDIO_BYTES,
	SOUNDBOARD_MAX_BASE64_CHARS,
	SOUNDBOARD_POLICY_DEFAULTS,
	SoundboardErrorCodes,
	SoundboardReportEvidenceStates,
} from './SoundboardConstants';
import {
	type SoundboardBlockParams,
	SoundboardBlocksResponse,
	SoundboardEvictRequest,
	SoundboardGuildSoundListResponse,
	type SoundboardGuildSoundParams,
	SoundboardGuildSoundUpdateRequest,
	SoundboardMeResponse,
	SoundboardPickerResponse,
	SoundboardPinScope,
	SoundboardPinsUpdateRequest,
	SoundboardPinsUpdateResponse,
	SoundboardPlayRequest,
	SoundboardPolicy,
	SoundboardPolicyUpdateRequest,
	SoundboardReportRequest,
	SoundboardReportTarget,
	SoundboardReportTargetQuery,
	SoundboardSettingsUpdateRequest,
	SoundboardSoundCreateRequest,
	SoundboardSoundPlayEvent,
	SoundboardSoundRef,
	SoundboardSoundUpdateRequest,
	SoundboardUserUpdateEvent,
} from './SoundboardSchemas';

describe('soundboard contracts', () => {
	it('validates report requests and targets', () => {
		const steps = [
			{screen_id: 'profile_intro'},
			{screen_id: 'profile_parts', item_ids: ['name']},
			{screen_id: 'root_user', option_id: 'spam'},
			{screen_id: 'spam_profile', option_id: 'spam_profile'},
		];
		const request = {revision_hash: 'revision', steps};
		expect(SoundboardReportRequest.parse(request)).toEqual(request);
		expect(SoundboardReportRequest.parse({...request, channel_id: '123'})).toEqual({...request, channel_id: '123'});
		for (const invalid of [
			{...request, steps: []},
			{...request, steps: Array(17).fill(steps[0])},
			{steps},
			{...request, channel_id: 'invalid'},
		]) {
			expect(SoundboardReportRequest.safeParse(invalid).success).toBe(false);
		}
		expect(SoundboardReportTargetQuery.parse({})).toEqual({});
		expect(SoundboardReportTargetQuery.parse({channel_id: '123'})).toEqual({channel_id: '123'});
		const target = {
			sound: {id: '123', name: 'Hello', owner_kind: 'guild', owner_id: '456', deleted: true},
			reported_user: {
				id: '789',
				username: 'user',
				discriminator: '0001',
				global_name: null,
				avatar: null,
				avatar_color: null,
				flags: 0,
			},
		};
		expect(SoundboardReportTarget.parse(target)).toEqual(target);
	});

	it('preserves report evidence states', () => {
		expect(SoundboardReportEvidenceStates).toEqual(['pending', 'copied', 'lost', 'cleared']);
	});
	it('validates pin slots and unique sound IDs', () => {
		const ref = {kind: 'personal', id: '1300000000000000001'};
		expect(SoundboardPinsUpdateRequest.safeParse({scope: 'dm', slots: []}).success).toBe(true);
		expect(SoundboardPinsUpdateRequest.safeParse({scope: 'dm', slots: [ref, ...Array(9).fill(null)]}).success).toBe(
			true,
		);
		for (const slots of [
			Array(11).fill(null),
			[ref, ref],
			[ref, {...ref, kind: 'favorite'}],
			[{...ref, kind: 'unknown'}],
			[{...ref, id: 'invalid'}],
		]) {
			expect(SoundboardPinsUpdateRequest.safeParse({scope: 'dm', slots}).success).toBe(false);
		}
	});

	it('validates scopes, pin kinds, and pin write versions', () => {
		for (const scope of ['dm', '1300000000000000001']) expect(SoundboardPinScope.safeParse(scope).success).toBe(true);
		for (const scope of ['DM', '', 'g:1']) expect(SoundboardPinScope.safeParse(scope).success).toBe(false);
		for (const kind of ['community', 'default', 'trending']) {
			expect(SoundboardSoundRef.safeParse({kind, id: '1300000000000000001'}).success).toBe(true);
		}
		expect(SoundboardPinsUpdateRequest.safeParse({slots: []}).success).toBe(false);
		const response = {
			epoch: '',
			revision: 0,
			favorites: [],
			pins: [],
			volume: 100,
			scope: 'dm',
			slots: [],
			pin_version: 1,
		};
		expect(SoundboardPinsUpdateResponse.parse(response)).toEqual(response);
		for (const pin_version of [undefined, 0, -1]) {
			expect(SoundboardPinsUpdateResponse.safeParse({...response, pin_version}).success).toBe(false);
		}
	});

	it('validates volume bounds and integer values', () => {
		for (const volume of [0, 100, 200]) {
			expect(SoundboardSettingsUpdateRequest.safeParse({volume}).success).toBe(true);
		}
		for (const volume of [-1, 201, 50.5, '100']) {
			expect(SoundboardSettingsUpdateRequest.safeParse({volume}).success).toBe(false);
		}
	});

	it('parses user updates and optional me response revisions', () => {
		const favorite = {
			id: '1300000000000000001',
			name: 'Hello',
			emoji: null,
			owner_kind: 'guild',
			owner_id: '1300000000000000002',
			creator_id: '1300000000000000003',
			hash: 'a'.repeat(64),
			duration_ms: 1000,
			size_bytes: 100,
			is_default: false,
			created_at: '2026-01-01T00:00:00Z',
		};
		const state = {epoch: '', revision: 0, favorites: [favorite], pins: [null], volume: 100};
		expect(SoundboardUserUpdateEvent.parse(state)).toEqual(state);
		const {epoch: _, ...withoutEpoch} = state;
		expect(SoundboardUserUpdateEvent.safeParse(withoutEpoch).success).toBe(false);
		const me = {server_time: 0, sounds: [], favorites: [favorite], pins: [], volume: 100};
		expect(SoundboardMeResponse.parse(me)).toEqual(me);
		expect(SoundboardMeResponse.parse({...me, epoch: 'epoch', revision: 1})).toEqual({
			...me,
			epoch: 'epoch',
			revision: 1,
		});
	});

	it('parses blocks and external plays with a missing sender', () => {
		expectTypeOf<SoundboardBlockParams['sound_id']>().toEqualTypeOf<bigint>();
		const response = {
			server_time: 1,
			blocked: [
				{
					sound_id: '1300000000000000001',
					name: 'Hello',
					owner_id: '1300000000000000002',
					blocked_by: '1300000000000000003',
					blocked_at: '2026-01-01T00:00:00Z',
				},
			],
			recent_external: [
				{
					sound_id: '1300000000000000001',
					name: 'Hello',
					emoji: null,
					owner_id: '1300000000000000002',
					duration_ms: 1000,
					last_played_at: 1,
					last_sender: null,
					blocked: true,
				},
			],
		};
		expect(SoundboardBlocksResponse.parse(response)).toEqual(response);
	});

	it('validates policy defaults and integer bounds', () => {
		expect(SoundboardPolicy.parse(SOUNDBOARD_POLICY_DEFAULTS)).toEqual(SOUNDBOARD_POLICY_DEFAULTS);
		const {allow_suggestions: _, ...legacyPolicy} = SOUNDBOARD_POLICY_DEFAULTS;
		expect(SoundboardPolicy.safeParse(legacyPolicy).success).toBe(false);
		for (const cooldown_s of [-1, 61, 1.5]) {
			expect(SoundboardPolicy.safeParse({...SOUNDBOARD_POLICY_DEFAULTS, cooldown_s}).success).toBe(false);
		}
		for (const channel_limit_per_min of [0, 31, 1.5]) {
			expect(SoundboardPolicy.safeParse({...SOUNDBOARD_POLICY_DEFAULTS, channel_limit_per_min}).success).toBe(false);
		}
	});

	it('parses picker responses with or without personal_allowed', () => {
		const picker = {
			server_time: 0,
			scope: 'dm',
			pin_slots: [],
			pin_version: 0,
			pinned: [],
			community: [],
			favorites: [],
			personal: [],
			recent: [],
			play_counts: [],
			trending: [],
			defaults: [],
		};
		expect(SoundboardPickerResponse.parse(picker)).toEqual(picker);
		const sound = {
			id: '1300000000000000001',
			name: 'Hello',
			emoji: null,
			owner_kind: 'guild',
			owner_id: '1300000000000000002',
			creator_id: '1300000000000000003',
			hash: 'a'.repeat(64),
			duration_ms: 1000,
			size_bytes: 100,
			is_default: false,
			created_at: '2026-01-01T00:00:00Z',
		};
		for (const key of ['scope', 'pin_version', 'trending', 'defaults'] as const) {
			const invalid = {...picker, [key]: undefined};
			expect(SoundboardPickerResponse.safeParse(invalid).success).toBe(false);
		}
		for (const invalid of [
			{...picker, pin_version: -1},
			{...picker, trending: [sound]},
			{...picker, defaults: [sound]},
			{...picker, community: Array(101).fill(sound)},
		])
			expect(SoundboardPickerResponse.safeParse(invalid).success).toBe(false);

		expect(SoundboardPickerResponse.parse({...picker, suggestions_allowed: false})).toEqual({
			...picker,
			suggestions_allowed: false,
		});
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
		for (const update of [{cooldown_s: 0}, {allow_external: false}, {allow_suggestions: true}]) {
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
