// SPDX-License-Identifier: AGPL-3.0-or-later

import {i18n} from '@lingui/core';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	flag: {on: true},
	media: {
		connected: true,
		channelId: '300' as string | null,
		guildId: null as string | null,
		connectionId: 'conn-1' as string | null,
	},
	local: {selfDeaf: false, mutedUsers: new Set<string>()},
	prefs: {mutedSounds: new Set<string>()},
}));

vi.mock('@app/features/tetatet/soundboard/state/SoundboardRecentlyHeard', () => ({default: {record: vi.fn()}}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {applyMe: vi.fn(), setRefetch: vi.fn(), volume: 100},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardSessionSync', () => ({
	startSoundboardSessionSync: vi.fn(),
}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug = vi.fn();
		info = vi.fn();
		warn = vi.fn();
		error = vi.fn();
	},
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({fetchSoundboardMe: vi.fn()}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardLibrary', () => ({default: {applyMe: vi.fn()}}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardFlag', () => ({isSoundboardEnabled: () => mocks.flag.on}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardListenerPrefs', () => ({
	default: {isSoundMuted: (id: string) => mocks.prefs.mutedSounds.has(id)},
}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_CLICK_TO_HEAR_DESCRIPTOR: {id: 'click', message: 'Click anywhere to hear soundboard sounds.'},
	SOUNDBOARD_PLAYED_TOAST_DESCRIPTOR: {id: 'played', message: '{name} played a sound'},
}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({default: mocks.media}));
vi.mock('@app/features/voice/state/LocalVoiceState', () => ({default: {getSelfDeaf: () => mocks.local.selfDeaf}}));
vi.mock('@app/features/voice/state/ParticipantVolume', () => ({
	default: {isLocalMuted: (id: string) => mocks.local.mutedUsers.has(id)},
}));
vi.mock('@app/features/voice/state/VoiceSettings', () => ({
	default: {getOutputDeviceId: () => 'default', getOutputVolume: () => 100},
}));
vi.mock('@app/features/voice/engine/VoiceSharedAudioContext', () => ({
	resolveAudioContextConstructor: () =>
		(globalThis as {window?: {AudioContext?: unknown}}).window?.AudioContext ?? null,
}));
vi.mock('@app/features/messaging/utils/DesktopResourceUrl', () => ({wrapDesktopLocalResourceURL: (u: string) => u}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: vi.fn()}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {currentUserId: '200', getUser: (id: string) => ({id, username: `user${id}`})},
}));
vi.mock('@app/features/user/utils/NicknameUtils', () => ({
	getDisplayName: (u: {username: string}) => u.username,
	getNickname: (u: {username: string}) => u.username,
}));

import {handleSoundboardSoundPlay} from '@app/features/tetatet/soundboard/events/SoundboardSoundPlay';
import SoundboardAudioCache from '@app/features/tetatet/soundboard/playback/SoundboardAudioCache';
import {resetSoundboardCallSession} from '@app/features/tetatet/soundboard/playback/SoundboardCallSession';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import SoundboardSpeaking from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';
import SoundboardSeenPlays from '@app/features/tetatet/soundboard/state/SoundboardSeenPlays';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';

i18n.loadAndActivate({locale: 'en', messages: {}});

const HASH = 'c'.repeat(64);
const CTX = {} as never;

class FakeSource {
	started = false;
	stopped = false;
	startThrows = false;
	onended: (() => void) | null = null;
	connect(node: unknown): unknown {
		return node;
	}
	start(): void {
		if (this.startThrows) throw new Error('start');
		this.started = true;
	}
	stop(): void {
		this.stopped = true;
	}
	finish(): void {
		this.onended?.();
	}
}

class FakeContext {
	static instances: Array<FakeContext> = [];
	static startSuspended = false;
	static nextStartThrows = false;
	state: 'running' | 'suspended' | 'closed' = FakeContext.startSuspended ? 'suspended' : 'running';
	sources: Array<FakeSource> = [];
	destination = {};
	gestureHappened = false;
	decodeFails = false;
	constructor() {
		FakeContext.instances.push(this);
	}
	createBufferSource(): FakeSource {
		const source = new FakeSource();
		source.startThrows = FakeContext.nextStartThrows;
		FakeContext.nextStartThrows = false;
		this.sources.push(source);
		return source;
	}
	createGain(): {gain: {value: number}; connect: (node: unknown) => unknown} {
		return {gain: {value: 1}, connect: (node) => node};
	}
	async decodeAudioData(): Promise<unknown> {
		if (this.decodeFails) throw new Error('decode');
		return {duration: 1};
	}
	resume(): Promise<void> {
		if (this.gestureHappened) this.state = 'running';
		return Promise.resolve();
	}
}

class FakeBody {
	listeners = new Map<string, Set<() => void>>();
	addEventListener(type: string, fn: () => void): void {
		if (!this.listeners.has(type)) this.listeners.set(type, new Set());
		this.listeners.get(type)?.add(fn);
	}
	removeEventListener(type: string, fn: () => void): void {
		this.listeners.get(type)?.delete(fn);
	}
	fire(type: string): void {
		for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
	}
}

let counter = 0;

function makeEvent(overrides: Record<string, unknown> = {}, ageMs = 0): Record<string, unknown> {
	counter += 1;
	return {
		play_id: `ring-play-id-${String(counter).padStart(16, '0')}`,
		issued_at: Date.now() - ageMs,
		channel_id: '300',
		guild_id: null,
		sender_id: '100',
		sound: {id: '900', name: 'Airhorn', hash: HASH, duration_ms: 1000, owner_kind: 'user', owner_id: '100'},
		url: `https://media.example/tetatet-soundboard/900/${HASH}.wav?u=200&ex=1767225600&hm=${'A'.repeat(43)}`,
		url_expires_at: 1_767_225_600_000,
		...overrides,
	};
}

function ctx(): FakeContext {
	return FakeContext.instances[FakeContext.instances.length - 1] as FakeContext;
}

function ringing(userId = '100'): boolean {
	return SoundboardSpeaking.isSpeaking(userId);
}

describe('soundboard speaking ring from the SOUNDBOARD_SOUND_PLAY event', () => {
	let body: FakeBody;
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		mocks.flag.on = true;
		Object.assign(mocks.media, {connected: true, channelId: '300', guildId: null, connectionId: 'conn-1'});
		mocks.local.selfDeaf = false;
		mocks.local.mutedUsers.clear();
		mocks.prefs.mutedSounds.clear();
		FakeContext.instances = [];
		FakeContext.startSuspended = false;
		FakeContext.nextStartThrows = false;
		body = new FakeBody();
		vi.stubGlobal('window', {AudioContext: FakeContext, document: {body}});
		fetchMock = vi.fn(async () => ({ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8)}));
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('caches', undefined);
		SoundboardServerClock.reset();
		SoundboardSeenPlays.reset();
		SoundboardPlaybackEngine.reset();
		SoundboardAudioCache.reset();
		SoundboardSpeaking.clear();
		resetSoundboardCallSession();
		SoundboardServerClock.sample(Date.now(), Date.now(), Date.now());
	});

	afterEach(() => {
		SoundboardSpeaking.clear();
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it('stays off until the audio really starts, then turns on and off with the source', async () => {
		let release: (value: unknown) => void = () => {};
		fetchMock.mockImplementation(() => new Promise((resolve) => (release = resolve)));
		const pending = handleSoundboardSoundPlay(makeEvent(), CTX);
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(ringing()).toBe(false);
		release({ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8)});
		await pending;
		expect(ctx().sources[0].started).toBe(true);
		expect(ringing()).toBe(true);
		expect(ringing('555')).toBe(false);
		ctx().sources[0].finish();
		expect(ringing()).toBe(false);
	});

	it('uses the real playback length, not the advertised duration', async () => {
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(ringing()).toBe(true);
		ctx().sources[0].finish();
		expect(ringing()).toBe(false);
	});

	it('extends the ring across overlapping plays from the same sender until the last ends', async () => {
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		const [first, second] = ctx().sources;
		first.finish();
		expect(ringing()).toBe(true);
		first.finish();
		expect(ringing()).toBe(true);
		second.finish();
		expect(ringing()).toBe(false);
	});

	it('keeps senders apart', async () => {
		await handleSoundboardSoundPlay(makeEvent({sender_id: '100'}), CTX);
		await handleSoundboardSoundPlay(makeEvent({sender_id: '101'}), CTX);
		ctx().sources[0].finish();
		expect(ringing('100')).toBe(false);
		expect(ringing('101')).toBe(true);
	});

	it('does not double count when the overlap cap stops the oldest source', async () => {
		for (let i = 0; i < 5; i++) await handleSoundboardSoundPlay(makeEvent(), CTX);
		const sources = ctx().sources;
		expect(sources[0].stopped).toBe(true);
		sources[0].finish();
		expect(ringing()).toBe(true);
		for (const source of sources.slice(1, 4)) source.finish();
		expect(ringing()).toBe(true);
		sources[4].finish();
		expect(ringing()).toBe(false);
	});

	it('rings for the sender own event', async () => {
		await handleSoundboardSoundPlay(makeEvent({sender_id: '200'}), CTX);
		expect(ringing('200')).toBe(true);
		ctx().sources[0].finish();
		expect(ringing('200')).toBe(false);
	});

	it.each([
		['the sender is locally muted', () => mocks.local.mutedUsers.add('100')],
		['the sound is muted', () => mocks.prefs.mutedSounds.add('900')],
		[
			'the listener is deafened',
			() => {
				mocks.local.selfDeaf = true;
			},
		],
		[
			'the soundboard flag is off',
			() => {
				mocks.flag.on = false;
			},
		],
	])('never rings when %s', async (_name, arrange) => {
		arrange();
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(ringing()).toBe(false);
		expect(FakeContext.instances.flatMap((c) => c.sources)).toHaveLength(0);
	});

	it('never rings for a stale event', async () => {
		await handleSoundboardSoundPlay(makeEvent({}, 2100), CTX);
		expect(ringing()).toBe(false);
	});

	it('never rings for an event for another channel', async () => {
		await handleSoundboardSoundPlay(makeEvent({channel_id: '301'}), CTX);
		expect(ringing()).toBe(false);
	});

	it('never rings when the fetch fails', async () => {
		fetchMock.mockImplementation(async () => ({ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0)}));
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(ringing()).toBe(false);
	});

	it('never rings when decoding fails', async () => {
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		ctx().sources[0].finish();
		SoundboardAudioCache.reset();
		ctx().decodeFails = true;
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(ringing()).toBe(false);
	});

	it('never rings when the listener switches calls during the fetch', async () => {
		let release: (value: unknown) => void = () => {};
		fetchMock.mockImplementation(() => new Promise((resolve) => (release = resolve)));
		const pending = handleSoundboardSoundPlay(makeEvent(), CTX);
		await vi.advanceTimersByTimeAsync(0);
		Object.assign(mocks.media, {channelId: '301', connectionId: 'conn-2'});
		release({ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8)});
		await pending;
		expect(ringing()).toBe(false);
	});

	it('rings a held play only once a gesture lets it start', async () => {
		FakeContext.startSuspended = true;
		await handleSoundboardSoundPlay(makeEvent({}, 300), CTX);
		expect(ringing()).toBe(false);
		await vi.advanceTimersByTimeAsync(500);
		expect(ringing()).toBe(false);
		ctx().gestureHappened = true;
		body.fire('click');
		await vi.advanceTimersByTimeAsync(0);
		expect(ringing()).toBe(true);
		ctx().sources[0].finish();
		expect(ringing()).toBe(false);
	});

	it('never rings for a held play that went stale', async () => {
		FakeContext.startSuspended = true;
		await handleSoundboardSoundPlay(makeEvent({}, 300), CTX);
		await vi.advanceTimersByTimeAsync(2500);
		ctx().gestureHappened = true;
		body.fire('click');
		await vi.advanceTimersByTimeAsync(0);
		expect(ringing()).toBe(false);
	});

	it('stops the audio and ends the ring once when the engine resets', async () => {
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(ringing()).toBe(true);
		const source = ctx().sources[0];
		SoundboardPlaybackEngine.reset();
		expect(source.stopped).toBe(true);
		expect(ringing()).toBe(false);
		const next = SoundboardSpeaking.begin('100');
		source.finish();
		expect(ringing()).toBe(true);
		next();
	});

	it('never rings when the source fails to start, and a failed start does not eat the overlap cap', async () => {
		FakeContext.nextStartThrows = true;
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(ringing()).toBe(false);
		for (let i = 0; i < 4; i++) await handleSoundboardSoundPlay(makeEvent(), CTX);
		const live = ctx().sources.filter((s) => s.started);
		expect(live).toHaveLength(4);
		expect(live.some((s) => s.stopped)).toBe(false);
		expect(ringing()).toBe(true);
	});

	it('leaves no timer behind', async () => {
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(vi.getTimerCount()).toBe(0);
	});
});
