// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const sounds = vi.hoisted(() => ({
	playOneShot: vi.fn(async (_sound: string, _signal?: AbortSignal, _options?: unknown) => true),
	playSound: vi.fn(),
}));

vi.mock('@app/features/notification/utils/SoundUtils', () => ({
	SoundType: {UserJoin: 'UserJoin', UserLeave: 'UserLeave'},
}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug(): void {}
		info(): void {}
		warn(): void {}
		error(): void {}
	},
}));
vi.mock('@app/features/ui/commands/SoundCommands', () => ({
	playOneShotSoundImmediatelyBypassingSelfDeafened: sounds.playOneShot,
	playSoundBypassingSelfDeafened: sounds.playSound,
}));
vi.mock('@app/features/voice/state/VoiceRegionTeleport', () => ({
	default: {shouldSuppressRejoinSounds: () => false},
}));
vi.mock('@app/features/voice/engine/mesh/VoiceMeshRoom', () => ({isVoiceMeshRoom: () => false}));
vi.mock('@app/features/voice/engine/ScreenShareCodecNegotiation', () => ({
	default: {bind: () => () => {}, dispose: () => {}, publishLocalCapabilities: async () => {}},
}));
vi.mock('@app/features/voice/engine/ScreenSharePublicationMigration', () => ({
	default: {bind: () => () => {}, dispose: () => {}},
}));
vi.mock('@app/features/voice/engine/VoiceEffectiveAudioState', () => ({
	getEffectiveAudioState: () => ({effectiveDeaf: false}),
}));
vi.mock('@app/features/voice/engine/VoiceIdleActivityBridge', () => ({noteLocalVoiceActivity: () => {}}));
vi.mock('@app/features/voice/engine/VoiceMediaGraphStore', () => ({
	voiceMediaGraphStore: {transition: () => {}, nowMs: () => 0},
}));
vi.mock('@app/features/voice/engine/VoiceStreamWatchState', () => ({
	cancelDeferredStopWatchingStreamKey: () => {},
	deferStopWatchingStreamKey: () => {},
	getStreamKeyForParticipantIdentity: () => null,
}));
vi.mock('@app/features/voice/engine/VoiceTrackSource', () => ({VoiceTrackSource: {ScreenShare: 'screen_share'}}));
vi.mock('@app/features/voice/state/ParticipantVolume', () => ({default: {}}));
vi.mock('@app/features/voice/state/ScreenShareWatchFailures', () => ({
	ScreenShareWatchErrorCode: {},
	ScreenShareWatchFailures: {},
}));
vi.mock('@app/features/voice/utils/ScreenShareCodecDiagnostics', () => ({monitorScreenShareDecodeHealth: () => {}}));
vi.mock('@app/features/voice/utils/VideoDecoderCapabilities', () => ({markScreenShareDecodeFailure: () => false}));
vi.mock('livekit-client', () => {
	const names = new Proxy({}, {get: (_target, key) => String(key)});
	return {
		ConnectionState: {Connected: 'connected', Connecting: 'connecting', Disconnected: 'disconnected'},
		ParticipantEvent: names,
		RoomEvent: names,
		Track: {Kind: names, Source: names},
	};
});

type Handler = (...args: Array<unknown>) => unknown;

interface FakeRoom {
	state: string;
	localParticipant: {identity: string; on: () => void; off: () => void};
	remoteParticipants: Map<string, unknown>;
	on: (event: string, handler: Handler) => FakeRoom;
	emit: (event: string) => Promise<unknown>;
}

function createRoom(identity: string): FakeRoom {
	const handlers = new Map<string, Handler>();
	const room: FakeRoom = {
		state: 'connecting',
		localParticipant: {identity, on: () => {}, off: () => {}},
		remoteParticipants: new Map(),
		on: (event, handler) => {
			handlers.set(event, handler);
			return room;
		},
		emit: async (event) => handlers.get(event)?.(),
	};
	return room;
}

function stub<T extends object>(overrides: Partial<Record<string, unknown>> = {}): T {
	const target: Record<string | symbol, unknown> = {...overrides};
	return new Proxy(target, {
		get: (object, key) => {
			if (!(key in object)) object[key] = vi.fn();
			return object[key];
		},
	}) as T;
}

interface Harness {
	room: FakeRoom;
	order: Array<string>;
	finishMicrophone: () => void;
	connected: Promise<unknown>;
}

const CHANNEL_ID = 'channel-1';
const USER_ID = '1001';

async function connect(
	connectionId: string,
	options: {micReady?: boolean; userMovePending?: boolean; channelId?: string} = {},
): Promise<Harness> {
	const {bindRoomEvents} = await import('@app/features/voice/engine/VoiceRoomEventBinder');
	const room = createRoom(`user_${USER_ID}_${connectionId}`);
	const order: Array<string> = [];
	let finishMicrophone!: () => void;
	const microphone = new Promise<void>((resolve) => {
		finishMicrophone = resolve;
	});
	if (options.micReady !== false) finishMicrophone();
	sounds.playOneShot.mockImplementation(async () => {
		order.push('chime');
		return true;
	});
	bindRoomEvents(
		room as never,
		1,
		'guild-1',
		options.channelId ?? CHANNEL_ID,
		{onConnected: async () => {}, onDisconnected: () => {}, onReconnecting: () => {}, onReconnected: () => {}},
		stub({
			participants: stub(),
			permissions: stub(),
			remoteSpeaking: stub(),
			mediaState: stub(),
			screenShare: stub(),
			subscriptions: stub(),
			connection: stub({
				createGuardedHandler:
					(_attemptId: number, handler: Handler) =>
					(...args: Array<unknown>) =>
						handler(...args),
				isUserMovePending: () => options.userMovePending === true,
			}),
			media: stub({
				ensureMicrophone: async () => {
					order.push('microphone:start');
					await microphone;
					order.push('microphone:ready');
				},
				applyAllLocalAudioPreferences: () => order.push('preferences'),
				playEntranceSound: async () => {
					order.push('entrance');
				},
			}),
		}),
	);
	room.state = 'connected';
	const connected = room.emit('Connected');
	return {room, order, finishMicrophone, connected};
}

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	sounds.playOneShot.mockClear();
	sounds.playSound.mockClear();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('join chime for the participant who joins', () => {
	it('plays once, after the microphone and output preferences are ready', async () => {
		const harness = await connect('conn-a', {micReady: false});
		await vi.advanceTimersByTimeAsync(1000);
		expect(sounds.playOneShot).not.toHaveBeenCalled();
		harness.finishMicrophone();
		await vi.advanceTimersByTimeAsync(0);
		await harness.connected;
		expect(sounds.playOneShot).toHaveBeenCalledOnce();
		expect(sounds.playOneShot.mock.calls[0]?.[0]).toBe('UserJoin');
		expect(harness.order.slice(0, 3)).toEqual(['microphone:start', 'microphone:ready', 'preferences']);
		expect(harness.order.slice(3).sort()).toEqual(['chime', 'entrance']);
	});

	it('does not play again when the same connection reconnects', async () => {
		await (await connect('conn-a')).connected;
		await vi.advanceTimersByTimeAsync(60_000);
		const reconnect = await connect('conn-a');
		await reconnect.connected;
		await vi.advanceTimersByTimeAsync(0);
		expect(sounds.playOneShot).toHaveBeenCalledOnce();
		expect(reconnect.order).toContain('entrance');
	});

	it('plays again for a new join with a new connection id', async () => {
		await (await connect('conn-a')).connected;
		await vi.advanceTimersByTimeAsync(60_000);
		await (await connect('conn-b')).connected;
		await vi.advanceTimersByTimeAsync(0);
		expect(sounds.playOneShot).toHaveBeenCalledTimes(2);
	});

	it('plays again when a server move brings the same connection back to a channel', async () => {
		await (await connect('conn-a')).connected;
		await vi.advanceTimersByTimeAsync(60_000);
		await (await connect('conn-a', {channelId: 'channel-2'})).connected;
		await vi.advanceTimersByTimeAsync(60_000);
		await (await connect('conn-a')).connected;
		await vi.advanceTimersByTimeAsync(0);
		expect(sounds.playOneShot).toHaveBeenCalledTimes(3);
	});

	it('plays after the timeout when the microphone never becomes ready', async () => {
		await connect('conn-a', {micReady: false});
		await vi.advanceTimersByTimeAsync(4999);
		expect(sounds.playOneShot).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(sounds.playOneShot).toHaveBeenCalledOnce();
	});

	it('stays quiet when the room disconnects before local audio is ready', async () => {
		const harness = await connect('conn-a', {micReady: false});
		harness.room.state = 'disconnected';
		harness.finishMicrophone();
		await harness.connected;
		await vi.advanceTimersByTimeAsync(0);
		expect(sounds.playOneShot).not.toHaveBeenCalled();
		expect(harness.order).not.toContain('entrance');
	});

	it('stays quiet while the user is being moved', async () => {
		await (await connect('conn-a', {userMovePending: true})).connected;
		await vi.advanceTimersByTimeAsync(0);
		expect(sounds.playOneShot).not.toHaveBeenCalled();
	});
});
