// SPDX-License-Identifier: AGPL-3.0-or-later

import {i18n} from '@lingui/core';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	logs: [] as Array<{level: string; args: Array<unknown>}>,
	createToast: vi.fn(),
	recordHeard: vi.fn(),
	getNickname: vi.fn((u: {username: string}) => `nick-${u.username}`),
	fetchSoundboardMe: vi.fn(),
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

vi.mock('@app/features/tetatet/soundboard/state/SoundboardRecentlyHeard', () => ({
	default: {record: mocks.recordHeard},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {applyMe: vi.fn(), setRefetch: vi.fn(), volume: 100},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardSessionSync', () => ({
	startSoundboardSessionSync: vi.fn(),
}));
vi.mock('@app/features/platform/utils/AppLogger', () => {
	const record =
		(level: string) =>
		(...args: Array<unknown>) => {
			mocks.logs.push({level, args});
		};
	return {
		Logger: class {
			debug = record('debug');
			info = record('info');
			warn = record('warn');
			error = record('error');
		},
	};
});
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({fetchSoundboardMe: mocks.fetchSoundboardMe}));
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
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: mocks.createToast}));
vi.mock('@app/features/user/state/Users', () => ({
	default: {
		currentUserId: '200',
		getUser: (id: string) => ({id, username: `user${id}`}),
	},
}));
vi.mock('@app/features/user/utils/NicknameUtils', () => ({
	getDisplayName: (u: {username: string}) => u.username,
	getNickname: mocks.getNickname,
}));

import {
	handleSoundboardSoundPlay,
	resetSoundboardToastThrottle,
} from '@app/features/tetatet/soundboard/events/SoundboardSoundPlay';
import SoundboardAudioCache from '@app/features/tetatet/soundboard/playback/SoundboardAudioCache';
import {resetSoundboardCallSession} from '@app/features/tetatet/soundboard/playback/SoundboardCallSession';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';
import SoundboardSeenPlays from '@app/features/tetatet/soundboard/state/SoundboardSeenPlays';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';

i18n.loadAndActivate({locale: 'en', messages: {}});

const HASH = 'c'.repeat(64);
const CTX = {} as never;

class FakeSource {
	started = false;
	connect(node: unknown): unknown {
		return node;
	}
	start(): void {
		this.started = true;
	}
	stop(): void {}
}

class FakeContext {
	static instances: Array<FakeContext> = [];
	static startSuspended = false;
	state: 'running' | 'suspended' | 'closed' = FakeContext.startSuspended ? 'suspended' : 'running';
	sources: Array<FakeSource> = [];
	destination = {};
	constructor() {
		FakeContext.instances.push(this);
	}
	createBufferSource(): FakeSource {
		const source = new FakeSource();
		this.sources.push(source);
		return source;
	}
	createGain(): {gain: {value: number}; connect: (node: unknown) => unknown} {
		return {gain: {value: 1}, connect: (node) => node};
	}
	async decodeAudioData(): Promise<unknown> {
		return {duration: 1};
	}
	gestureHappened = false;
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

function makeEvent(overrides: Record<string, unknown> = {}, ageMs = 0, skew = 0): Record<string, unknown> {
	counter += 1;
	return {
		play_id: `play-id-${String(counter).padStart(16, '0')}`,
		issued_at: Date.now() + skew - ageMs,
		channel_id: '300',
		guild_id: null,
		sender_id: '100',
		sound: {id: '900', name: 'Airhorn', hash: HASH, duration_ms: 1000, owner_kind: 'user', owner_id: '100'},
		url: `https://media.example/tetatet-soundboard/900/${HASH}.wav?u=200&ex=1767225600&hm=${'A'.repeat(43)}`,
		url_expires_at: 1_767_225_600_000,
		...overrides,
	};
}

function meResponse(skew: number) {
	return {server_time: Date.now() + skew, sounds: [], favorites: [], pins: [], volume: 100};
}

function lastCtx(): FakeContext {
	return FakeContext.instances[FakeContext.instances.length - 1] as FakeContext;
}

function startedCount(): number {
	return FakeContext.instances.reduce((n, c) => n + c.sources.filter((s) => s.started).length, 0);
}

describe('handleSoundboardSoundPlay', () => {
	let body: FakeBody;
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		mocks.logs.length = 0;
		mocks.createToast.mockReset();
		mocks.recordHeard.mockReset();
		mocks.getNickname.mockClear();
		mocks.fetchSoundboardMe.mockReset();
		mocks.flag.on = true;
		Object.assign(mocks.media, {connected: true, channelId: '300', guildId: null, connectionId: 'conn-1'});
		mocks.local.selfDeaf = false;
		mocks.local.mutedUsers.clear();
		mocks.prefs.mutedSounds.clear();
		FakeContext.instances = [];
		FakeContext.startSuspended = false;
		body = new FakeBody();
		vi.stubGlobal('window', {AudioContext: FakeContext, document: {body}});
		fetchMock = vi.fn(async () => ({ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8)}));
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('caches', undefined);
		SoundboardServerClock.reset();
		SoundboardSeenPlays.reset();
		SoundboardPlaybackEngine.reset();
		SoundboardAudioCache.reset();
		resetSoundboardCallSession();
		resetSoundboardToastThrottle();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function withSample(skew = 0): void {
		SoundboardServerClock.sample(Date.now() + skew, Date.now(), Date.now());
	}

	it('drops an event for another channel', async () => {
		withSample();
		await handleSoundboardSoundPlay(makeEvent({channel_id: '301'}), CTX);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(startedCount()).toBe(0);
	});

	it('plays a guild event for the connected guild channel and drops one for another channel', async () => {
		withSample();
		mocks.media.guildId = '700';
		await handleSoundboardSoundPlay(makeEvent({guild_id: '700'}), CTX);
		expect(startedCount()).toBe(1);
		await handleSoundboardSoundPlay(makeEvent({guild_id: '700', channel_id: '301'}), CTX);
		expect(startedCount()).toBe(1);
	});

	it('names the sender with the guild nickname in a guild call and the display name in a DM', async () => {
		withSample();
		mocks.media.guildId = '700';
		await handleSoundboardSoundPlay(makeEvent({guild_id: '700'}), CTX);
		expect(mocks.getNickname).toHaveBeenCalledWith(expect.objectContaining({id: '100'}), '700', '300');
		expect(mocks.createToast.mock.calls[0][0].children).toContain('nick-user100');
		vi.advanceTimersByTime(2100);
		mocks.getNickname.mockClear();
		mocks.media.guildId = null;
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(mocks.getNickname).not.toHaveBeenCalled();
		expect(mocks.createToast.mock.calls[1][0].children).toContain('user100');
	});

	it('plays a seen play_id only once', async () => {
		withSample();
		const event = makeEvent();
		await handleSoundboardSoundPlay(event, CTX);
		await handleSoundboardSoundPlay(event, CTX);
		expect(startedCount()).toBe(1);
	});

	it.each([1000, -1000])('judges staleness on the server clock with a %i ms offset', async (skew) => {
		withSample(skew);
		await handleSoundboardSoundPlay(makeEvent({}, 1900, skew), CTX);
		expect(startedCount()).toBe(1);
		await handleSoundboardSoundPlay(makeEvent({}, 2100, skew), CTX);
		expect(startedCount()).toBe(1);
	});

	it.each([1000, -1000])('syncs once for a fresh receiver with a %i ms local skew', async (skew) => {
		mocks.fetchSoundboardMe.mockImplementation(async () => meResponse(skew));
		await handleSoundboardSoundPlay(makeEvent({}, 1900, skew), CTX);
		expect(mocks.fetchSoundboardMe).toHaveBeenCalledTimes(1);
		expect(startedCount()).toBe(1);
		await handleSoundboardSoundPlay(makeEvent({}, 2100, skew), CTX);
		expect(startedCount()).toBe(1);
		await handleSoundboardSoundPlay(makeEvent({}, 100, skew), CTX);
		expect(mocks.fetchSoundboardMe).toHaveBeenCalledTimes(1);
		expect(startedCount()).toBe(2);
	});

	it('drops with no_clock when the first sample fails, then recovers', async () => {
		mocks.fetchSoundboardMe.mockRejectedValue(new Error('network'));
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(mocks.fetchSoundboardMe).toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(startedCount()).toBe(0);
		expect(JSON.stringify(mocks.logs)).toContain('no_clock');

		mocks.fetchSoundboardMe.mockReset();
		mocks.fetchSoundboardMe.mockImplementation(async () => meResponse(0));
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(mocks.fetchSoundboardMe).toHaveBeenCalledTimes(1);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(startedCount()).toBe(1);
	});

	it('holds the first event of a receive-only listener until a gesture', async () => {
		FakeContext.startSuspended = true;
		mocks.fetchSoundboardMe.mockImplementation(async () => meResponse(0));
		await handleSoundboardSoundPlay(makeEvent({}, 300), CTX);
		expect(FakeContext.instances).toHaveLength(1);
		expect(startedCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(500);
		lastCtx().gestureHappened = true;
		body.fire('click');
		await vi.advanceTimersByTimeAsync(0);
		expect(startedCount()).toBe(1);
	});

	it('keeps the click-to-hear toast for a held play and thanks the sender only once it starts', async () => {
		FakeContext.startSuspended = true;
		withSample();
		await handleSoundboardSoundPlay(makeEvent({}, 300), CTX);
		expect(mocks.createToast).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(mocks.createToast.mock.calls[0])).toContain('Click anywhere');
		await vi.advanceTimersByTimeAsync(500);
		lastCtx().gestureHappened = true;
		body.fire('click');
		await vi.advanceTimersByTimeAsync(0);
		expect(startedCount()).toBe(1);
		expect(mocks.createToast).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(mocks.createToast.mock.calls[1])).toContain('user100 played a sound');
	});

	it('does not start a held play after the listener switched channels', async () => {
		FakeContext.startSuspended = true;
		withSample();
		await handleSoundboardSoundPlay(makeEvent({}, 300), CTX);
		mocks.media.channelId = '301';
		lastCtx().gestureHappened = true;
		body.fire('click');
		await vi.advanceTimersByTimeAsync(0);
		expect(startedCount()).toBe(0);
	});

	it('does not play when the listener leaves the call during clock sampling', async () => {
		let release: (value: unknown) => void = () => {};
		mocks.fetchSoundboardMe.mockImplementation(() => new Promise((resolve) => (release = resolve)));
		const pending = handleSoundboardSoundPlay(makeEvent(), CTX);
		await vi.advanceTimersByTimeAsync(0);
		mocks.media.channelId = '301';
		release(meResponse(0));
		await pending;
		expect(fetchMock).not.toHaveBeenCalled();
		expect(startedCount()).toBe(0);
	});

	it('does not play when the listener switches calls during fetch and decode', async () => {
		withSample();
		let release: (value: unknown) => void = () => {};
		fetchMock.mockImplementation(() => new Promise((resolve) => (release = resolve)));
		const pending = handleSoundboardSoundPlay(makeEvent(), CTX);
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		Object.assign(mocks.media, {channelId: '301', connectionId: 'conn-2'});
		release({ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8)});
		await pending;
		expect(startedCount()).toBe(0);
		expect(mocks.createToast).not.toHaveBeenCalled();
	});

	it.each([
		['missing sound', (e: Record<string, unknown>) => ({...e, sound: undefined})],
		['hash not hex', (e: Record<string, unknown>) => ({...e, sound: {...(e.sound as object), hash: 'z'.repeat(64)}})],
		['url not a URL', (e: Record<string, unknown>) => ({...e, url: 'not a url hm=SECRET'})],
		['issued_at a string', (e: Record<string, unknown>) => ({...e, issued_at: '123'})],
		['null', () => null],
	])('drops a malformed payload (%s) without throwing', async (_name, mutate) => {
		withSample();
		await expect(handleSoundboardSoundPlay(mutate(makeEvent()), CTX)).resolves.toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(startedCount()).toBe(0);
		const warns = mocks.logs.filter((l) => l.level === 'warn');
		expect(warns.length).toBeGreaterThanOrEqual(1);
		expect(JSON.stringify(warns)).not.toContain('hm=');
	});

	it('drops when the listener is deafened locally', async () => {
		withSample();
		mocks.local.selfDeaf = true;
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(startedCount()).toBe(0);
	});

	it('drops when the sender is locally muted', async () => {
		withSample();
		mocks.local.mutedUsers.add('100');
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(startedCount()).toBe(0);
	});

	it('drops a sound the listener muted', async () => {
		withSample();
		mocks.prefs.mutedSounds.add('900');
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(startedCount()).toBe(0);
	});

	it('records a fresh event from another user once', async () => {
		withSample();
		const event = makeEvent();
		await handleSoundboardSoundPlay(event, CTX);
		await handleSoundboardSoundPlay(event, CTX);
		expect(mocks.recordHeard).toHaveBeenCalledTimes(1);
		expect(mocks.recordHeard).toHaveBeenCalledWith({
			soundId: '900',
			name: 'Airhorn',
			ownerKind: 'user',
			ownerId: '100',
			senderId: '100',
			heardAt: Date.now(),
		});
	});

	it('does not record a stale, malformed or own event', async () => {
		withSample();
		await handleSoundboardSoundPlay(makeEvent({}, 2100), CTX);
		await handleSoundboardSoundPlay({...makeEvent(), sound: undefined}, CTX);
		await handleSoundboardSoundPlay(makeEvent({sender_id: '200'}), CTX);
		expect(mocks.recordHeard).not.toHaveBeenCalled();
	});

	it('records a locally muted sender without playing it', async () => {
		withSample();
		mocks.local.mutedUsers.add('100');
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(mocks.recordHeard).toHaveBeenCalledTimes(1);
		expect(startedCount()).toBe(0);
	});

	it('does nothing with the flag off', async () => {
		withSample();
		mocks.flag.on = false;
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(startedCount()).toBe(0);
		expect(FakeContext.instances).toHaveLength(0);
	});

	it('throttles the played-a-sound toast and skips the own sender', async () => {
		withSample();
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(mocks.createToast).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(2100);
		await handleSoundboardSoundPlay(makeEvent(), CTX);
		expect(mocks.createToast).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(2100);
		await handleSoundboardSoundPlay(makeEvent({sender_id: '200'}), CTX);
		expect(mocks.createToast).toHaveBeenCalledTimes(2);
		expect(startedCount()).toBe(4);
	});
});
