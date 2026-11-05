// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	order: [] as Array<string>,
	logs: [] as Array<{level: string; args: Array<unknown>}>,
	postSoundboardPlay: vi.fn(),
	play: vi.fn(),
	ensureContext: vi.fn(),
	createToast: vi.fn(),
	markSeen: vi.fn(),
	setPersonalAllowed: vi.fn(),
	now: {value: 10_000},
	media: {
		connected: true,
		channelId: '300' as string | null,
		connectionId: 'conn-1' as string | null,
		guildId: null as string | null,
	},
}));

vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug = (...args: Array<unknown>) => {
			mocks.order.push('debug');
			mocks.logs.push({level: 'debug', args});
		};
		warn = vi.fn();
		info = vi.fn();
		error = vi.fn();
	},
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({
	postSoundboardPlay: (...args: Array<unknown>) => {
		mocks.order.push('post');
		return mocks.postSoundboardPlay(...args);
	},
	toSoundboardError: (error: {code?: string | null; status?: number | null}) => ({
		code: error?.code ?? null,
		status: error?.status ?? null,
	}),
}));
vi.mock('@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine', () => ({
	default: {ensureContext: mocks.ensureContext, play: mocks.play},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardSeenPlays', () => ({
	default: {
		markSeen: (id: string) => {
			mocks.order.push('markSeen');
			mocks.markSeen(id);
		},
	},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardPickerState', () => ({
	default: {disablePersonal: mocks.setPersonalAllowed},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardServerClock', () => ({
	default: {serverNow: () => mocks.now.value},
}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_DEAFENED_DESCRIPTOR: {id: 'deafened'},
	SOUNDBOARD_JOIN_CALL_DESCRIPTOR: {id: 'join_call'},
	SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR: {id: 'missing_permission'},
	SOUNDBOARD_MUTED_DESCRIPTOR: {id: 'muted'},
	SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR: {id: 'personal_disabled'},
	SOUNDBOARD_TIMED_OUT_DESCRIPTOR: {id: 'timed_out'},
	SOUNDBOARD_PLAY_FAILED_DESCRIPTOR: {id: 'play_failed'},
	SOUNDBOARD_RATE_LIMITED_DESCRIPTOR: {id: 'rate_limited'},
	SOUNDBOARD_EXTERNAL_NOT_ALLOWED_ERROR_DESCRIPTOR: {id: 'external_disabled'},
	SOUNDBOARD_SOUND_BLOCKED_ERROR_DESCRIPTOR: {id: 'sound_blocked'},
}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: mocks.createToast}));
vi.mock('@app/features/user/state/Users', () => ({default: {currentUserId: '200'}}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({default: mocks.media}));
vi.mock('@lingui/core', () => ({i18n: {_: (descriptor: {id: string}) => descriptor.id}}));

import {playSoundboardSound} from '@app/features/tetatet/soundboard/picker/SoundboardPlayFlow';
import SoundboardSpeaking from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';

const SOUND = {
	id: '555',
	name: 'Airhorn',
	hash: 'a'.repeat(64),
} as SoundboardSoundEntry;

function response(overrides: Partial<{duplicate: boolean; issued_at: number}> = {}) {
	return {
		play_id: 'x',
		issued_at: mocks.now.value,
		server_time: mocks.now.value,
		url: 'https://media.example/tetatet-soundboard/555/hash.wav?u=1&ex=2&hm=3',
		url_expires_at: mocks.now.value + 300_000,
		duplicate: false,
		...overrides,
	};
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('playSoundboardSound', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mocks.order.length = 0;
		mocks.logs.length = 0;
		mocks.postSoundboardPlay.mockReset();
		mocks.play.mockReset();
		mocks.play.mockResolvedValue('played');
		mocks.ensureContext.mockReset();
		mocks.createToast.mockReset();
		mocks.markSeen.mockReset();
		mocks.setPersonalAllowed.mockReset();
		mocks.now.value = 10_000;
		mocks.media.connected = true;
		mocks.media.channelId = '300';
		mocks.media.connectionId = 'conn-1';
		mocks.media.guildId = null;
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('sends the connection id and a UUID play id', async () => {
		mocks.postSoundboardPlay.mockResolvedValue(response());
		await playSoundboardSound(SOUND);
		expect(mocks.postSoundboardPlay).toHaveBeenCalledTimes(1);
		const [channelId, body] = mocks.postSoundboardPlay.mock.calls[0];
		expect(channelId).toBe('300');
		expect(body).toEqual({sound_id: '555', connection_id: 'conn-1', play_id: expect.stringMatching(UUID_PATTERN)});
	});

	it('marks the play id seen and logs trigger_ms before the POST', async () => {
		mocks.postSoundboardPlay.mockResolvedValue(response());
		await playSoundboardSound(SOUND);
		const playId = mocks.postSoundboardPlay.mock.calls[0][1].play_id;
		expect(mocks.markSeen).toHaveBeenCalledWith(playId);
		const trigger = mocks.logs.find(
			(entry) => (entry.args[1] as {trigger_ms?: number} | undefined)?.trigger_ms === 10_000,
		);
		expect(trigger?.args[1]).toEqual({play_id: playId, trigger_ms: 10_000});
		expect(mocks.order.indexOf('markSeen')).toBeLessThan(mocks.order.indexOf('post'));
		expect(mocks.order.indexOf('debug')).toBeLessThan(mocks.order.indexOf('post'));
	});

	it('plays once from the response URL on a 200', async () => {
		const body = response();
		mocks.postSoundboardPlay.mockResolvedValue(body);
		await playSoundboardSound(SOUND);
		expect(mocks.play).toHaveBeenCalledTimes(1);
		expect(mocks.play.mock.calls[0][0]).toMatchObject({hash: SOUND.hash, url: body.url, issuedAt: body.issued_at});
	});

	it('rings the sender own avatar from the local start to the local end', async () => {
		mocks.postSoundboardPlay.mockResolvedValue(response());
		await playSoundboardSound(SOUND);
		const params = mocks.play.mock.calls[0][0] as {onStarted: () => void; onEnded: () => void};
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
		params.onStarted();
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(true);
		params.onEnded();
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
	});

	it('does not ring when the engine never starts the play', async () => {
		mocks.postSoundboardPlay.mockResolvedValue(response());
		mocks.play.mockResolvedValue('dropped_stale');
		await playSoundboardSound(SOUND);
		expect(SoundboardSpeaking.isSpeaking('200')).toBe(false);
	});

	it('plays a duplicate issued under 2 s ago', async () => {
		mocks.postSoundboardPlay.mockResolvedValue(response({duplicate: true, issued_at: 10_000 - 1_900}));
		await playSoundboardSound(SOUND);
		expect(mocks.play).toHaveBeenCalledTimes(1);
	});

	it('does not play a duplicate issued over 2 s ago', async () => {
		mocks.postSoundboardPlay.mockResolvedValue(response({duplicate: true, issued_at: 10_000 - 2_100}));
		await playSoundboardSound(SOUND);
		expect(mocks.play).not.toHaveBeenCalled();
	});

	it('retries a 409 once with the same play id', async () => {
		mocks.postSoundboardPlay
			.mockRejectedValueOnce({code: 'SOUNDBOARD_PLAY_IN_PROGRESS', status: 409})
			.mockResolvedValueOnce(response());
		const pending = playSoundboardSound(SOUND);
		await vi.advanceTimersByTimeAsync(250);
		await pending;
		expect(mocks.postSoundboardPlay).toHaveBeenCalledTimes(2);
		expect(mocks.postSoundboardPlay.mock.calls[1][1].play_id).toBe(mocks.postSoundboardPlay.mock.calls[0][1].play_id);
		expect(mocks.play).toHaveBeenCalledTimes(1);
		expect(mocks.createToast).not.toHaveBeenCalled();
	});

	it('gives up after one retry', async () => {
		mocks.postSoundboardPlay.mockRejectedValue({code: 'SOUNDBOARD_PLAY_IN_PROGRESS', status: 409});
		const pending = playSoundboardSound(SOUND);
		await vi.advanceTimersByTimeAsync(250);
		await pending;
		expect(mocks.postSoundboardPlay).toHaveBeenCalledTimes(2);
		expect(mocks.play).not.toHaveBeenCalled();
		expect(mocks.createToast).toHaveBeenCalledWith({type: 'error', children: 'play_failed'});
	});

	it('shows the rate-limit toast on a 429', async () => {
		mocks.postSoundboardPlay.mockRejectedValue({code: 'RATE_LIMITED', status: 429});
		await playSoundboardSound(SOUND);
		expect(mocks.createToast).toHaveBeenCalledWith({type: 'error', children: 'rate_limited'});
		expect(mocks.play).not.toHaveBeenCalled();
	});

	it('maps not-in-call and deafened errors to their toasts', async () => {
		mocks.postSoundboardPlay.mockRejectedValueOnce({code: 'SOUNDBOARD_NOT_IN_CALL', status: 403});
		await playSoundboardSound(SOUND);
		mocks.postSoundboardPlay.mockRejectedValueOnce({code: 'SOUNDBOARD_DEAFENED', status: 403});
		await playSoundboardSound(SOUND);
		expect(mocks.createToast.mock.calls.map((call) => call[0].children)).toEqual(['join_call', 'deafened']);
	});

	it.each([
		['SOUNDBOARD_MISSING_PERMISSION', 'missing_permission'],
		['SOUNDBOARD_MUTED', 'muted'],
		['SOUNDBOARD_TIMED_OUT', 'timed_out'],
		['SOUNDBOARD_PERSONAL_DISABLED', 'personal_disabled'],
	])('maps %s to its toast', async (code, toast) => {
		mocks.postSoundboardPlay.mockRejectedValue({code, status: 403});
		await playSoundboardSound(SOUND);
		expect(mocks.createToast).toHaveBeenCalledTimes(1);
		expect(mocks.createToast).toHaveBeenCalledWith({type: 'error', children: toast});
		expect(mocks.play).not.toHaveBeenCalled();
	});

	it('hides the personal section on SOUNDBOARD_PERSONAL_DISABLED only', async () => {
		mocks.postSoundboardPlay.mockRejectedValueOnce({code: 'SOUNDBOARD_MUTED', status: 403});
		await playSoundboardSound(SOUND);
		expect(mocks.setPersonalAllowed).not.toHaveBeenCalled();
		mocks.postSoundboardPlay.mockRejectedValueOnce({code: 'SOUNDBOARD_PERSONAL_DISABLED', status: 403});
		await playSoundboardSound(SOUND);
		expect(mocks.setPersonalAllowed).toHaveBeenCalledTimes(1);
	});

	it('still shows the rate-limit toast on a 429 in a guild call', async () => {
		mocks.media.guildId = '900';
		mocks.postSoundboardPlay.mockRejectedValue({code: 'RATE_LIMITED', status: 429});
		await playSoundboardSound(SOUND);
		expect(mocks.createToast).toHaveBeenCalledWith({type: 'error', children: 'rate_limited'});
	});

	it('makes no request without a connection id and says to join on this device', async () => {
		mocks.media.connectionId = null;
		await playSoundboardSound(SOUND);
		expect(mocks.postSoundboardPlay).not.toHaveBeenCalled();
		expect(mocks.createToast).toHaveBeenCalledWith({type: 'error', children: 'join_call'});
	});

	it('does nothing when not connected', async () => {
		mocks.media.connected = false;
		await playSoundboardSound(SOUND);
		expect(mocks.postSoundboardPlay).not.toHaveBeenCalled();
		expect(mocks.createToast).not.toHaveBeenCalled();
	});

	describe('outcome', () => {
		it('returns played on a success', async () => {
			mocks.postSoundboardPlay.mockResolvedValue(response());
			expect(await playSoundboardSound(SOUND)).toBe('played');
		});

		it('returns skipped without a call connection and for a stale duplicate', async () => {
			mocks.media.connected = false;
			expect(await playSoundboardSound(SOUND)).toBe('skipped');
			mocks.media.connected = true;
			mocks.postSoundboardPlay.mockResolvedValue(response({duplicate: true, issued_at: 10_000 - 2_100}));
			expect(await playSoundboardSound(SOUND)).toBe('skipped');
		});

		it('returns not_playable on SOUNDBOARD_SOUND_NOT_PLAYABLE and still shows the play-failed toast', async () => {
			mocks.postSoundboardPlay.mockRejectedValue({code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE', status: 403});
			expect(await playSoundboardSound(SOUND)).toBe('not_playable');
			expect(mocks.createToast).toHaveBeenCalledWith({type: 'error', children: 'play_failed'});
		});

		it.each([
			['SOUNDBOARD_EXTERNAL_DISABLED', 'external_disabled'],
			['SOUNDBOARD_SOUND_BLOCKED', 'sound_blocked'],
		])('shows the %s toast and returns not_playable', async (code, toast) => {
			mocks.postSoundboardPlay.mockRejectedValue({code, status: 403});
			expect(await playSoundboardSound(SOUND)).toBe('not_playable');
			expect(mocks.createToast).toHaveBeenCalledTimes(1);
			expect(mocks.createToast).toHaveBeenCalledWith({type: 'error', children: toast});
			expect(mocks.play).not.toHaveBeenCalled();
		});

		it('returns failed on a 429', async () => {
			mocks.postSoundboardPlay.mockRejectedValue({code: 'RATE_LIMITED', status: 429});
			expect(await playSoundboardSound(SOUND)).toBe('failed');
		});
	});
});
