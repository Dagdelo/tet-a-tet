// SPDX-License-Identifier: AGPL-3.0-or-later

import {i18n} from '@lingui/core';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	logs: [] as Array<{level: string; args: Array<unknown>}>,
	createToast: vi.fn(),
	wrap: vi.fn((url: string) => `desktop://${url}`),
	clock: {offset: 0},
	volumes: {soundboard: 100, output: 100},
	FakeContext: null as unknown as new () => unknown,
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
vi.mock('@app/features/messaging/utils/DesktopResourceUrl', () => ({wrapDesktopLocalResourceURL: mocks.wrap}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: mocks.createToast}));
vi.mock('@app/features/voice/state/VoiceSettings', () => ({
	default: {getOutputDeviceId: () => 'default', getOutputVolume: () => mocks.volumes.output},
}));
vi.mock('@app/features/voice/engine/VoiceSharedAudioContext', () => ({
	resolveAudioContextConstructor: () =>
		(globalThis as {window?: {AudioContext?: unknown}}).window?.AudioContext ?? null,
}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_CLICK_TO_HEAR_DESCRIPTOR: {id: 'click', message: 'Click anywhere to hear soundboard sounds.'},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardUserState', () => ({
	default: {
		get volume() {
			return mocks.volumes.soundboard;
		},
	},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardServerClock', () => ({
	default: {serverNow: () => Date.now() + mocks.clock.offset},
}));

import SoundboardAudioCache from '@app/features/tetatet/soundboard/playback/SoundboardAudioCache';
import SoundboardPlaybackEngine from '@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine';

i18n.loadAndActivate({locale: 'en', messages: {}});

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const SIGNATURE = 'SIGVALUE0123456789abcdefghijklmnopqrstuvwxyz';
const URL_A = `https://media.example/tetatet-soundboard/1/${HASH_A}.wav?u=2&ex=1767225600&hm=${SIGNATURE}`;

class FakeSource {
	buffer: unknown = null;
	started = false;
	stopped = false;
	onended: (() => void) | null = null;
	connect(node: unknown): unknown {
		return node;
	}
	start(): void {
		this.started = true;
	}
	stop(): void {
		this.stopped = true;
	}
}

class FakeContext {
	static instances: Array<FakeContext> = [];
	static startSuspended = false;
	state: 'running' | 'suspended' | 'closed';
	sources: Array<FakeSource> = [];
	gains: Array<{gain: {value: number}}> = [];
	destination = {};
	decode: () => Promise<unknown> = async () => ({duration: 1});
	constructor() {
		this.state = FakeContext.startSuspended ? 'suspended' : 'running';
		FakeContext.instances.push(this);
	}
	createBufferSource(): FakeSource {
		const source = new FakeSource();
		this.sources.push(source);
		return source;
	}
	createGain(): {gain: {value: number}; connect: (node: unknown) => unknown} {
		const node = {gain: {value: 1}, connect: (target: unknown) => target};
		this.gains.push(node);
		return node;
	}
	decodeAudioData(_bytes: ArrayBuffer): Promise<unknown> {
		return this.decode();
	}
	gestureHappened = false;
	resume(): Promise<void> {
		if (this.gestureHappened) this.state = 'running';
		return Promise.resolve();
	}
	allowResume(): void {
		this.gestureHappened = true;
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

function okResponse(): Response {
	return {ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8)} as unknown as Response;
}

function logText(): string {
	return JSON.stringify(mocks.logs.map((l) => l.args));
}

async function flush(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('SoundboardPlaybackEngine', () => {
	let body: FakeBody;
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		mocks.logs.length = 0;
		mocks.createToast.mockReset();
		mocks.wrap.mockClear();
		mocks.clock.offset = 0;
		mocks.volumes.soundboard = 100;
		mocks.volumes.output = 100;
		FakeContext.instances = [];
		FakeContext.startSuspended = false;
		body = new FakeBody();
		vi.stubGlobal('window', {AudioContext: FakeContext, document: {body}});
		fetchMock = vi.fn(async () => okResponse());
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('caches', undefined);
		SoundboardPlaybackEngine.reset();
		SoundboardAudioCache.reset();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function ctx(): FakeContext {
		return FakeContext.instances[FakeContext.instances.length - 1] as FakeContext;
	}

	it('plays through its own context and reports played', async () => {
		const result = await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		expect(result).toBe('played');
		expect(ctx().sources).toHaveLength(1);
		expect(ctx().sources[0]?.started).toBe(true);
	});

	it.each([
		[50, 100, 0.5],
		[200, 200, 3],
		[0, 100, 0],
	])('uses soundboard volume %i with output %i as gain %d', async (soundboard, output, expected) => {
		mocks.volumes.soundboard = soundboard;
		mocks.volumes.output = output;
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		expect(ctx().gains[0]?.gain.value).toBeCloseTo(expected);
	});

	it('stops the oldest source when a fifth overlaps', async () => {
		for (let i = 0; i < 5; i++) {
			await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		}
		const sources = ctx().sources;
		expect(sources).toHaveLength(5);
		expect(sources[0]?.stopped).toBe(true);
		expect(sources.slice(1).every((s) => !s.stopped)).toBe(true);
	});

	it('leaves no source, cache entry or pending state after a rejected fetch', async () => {
		fetchMock.mockRejectedValueOnce(new Error('boom'));
		const result = await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		expect(result).toBe('dropped_error');
		expect(ctx().sources).toHaveLength(0);
		expect(SoundboardAudioCache.getBuffer(HASH_A)).toBeNull();
		const retry = await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		expect(retry).toBe('played');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('treats a decode failure the same way', async () => {
		await SoundboardPlaybackEngine.play({hash: HASH_B, url: URL_A, issuedAt: Date.now()});
		ctx().decode = async () => {
			throw new Error('bad data');
		};
		const result = await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		expect(result).toBe('dropped_error');
		expect(ctx().sources).toHaveLength(1);
		expect(SoundboardAudioCache.getBuffer(HASH_A)).toBeNull();
	});

	it('keeps URLs and signatures out of the logs', async () => {
		fetchMock.mockResolvedValueOnce({ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0)});
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		fetchMock.mockRejectedValueOnce(new TypeError(`Failed to fetch ${URL_A}`));
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		ctx().decode = async () => {
			throw new Error(`decode failed for ${URL_A}`);
		};
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		const text = logText();
		expect(mocks.logs.length).toBeGreaterThanOrEqual(3);
		expect(text).not.toContain('https://');
		expect(text).not.toContain('u=');
		expect(text).not.toContain('ex=');
		expect(text).not.toContain('hm=');
		expect(text).not.toContain(SIGNATURE);
		expect(text).toContain(HASH_A);
	});

	it('plays a held event after a gesture within 2 s', async () => {
		FakeContext.startSuspended = true;
		const result = await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now() - 500});
		expect(result).toBe('held');
		expect(mocks.createToast).toHaveBeenCalledTimes(1);
		await flush();
		vi.advanceTimersByTime(800);
		ctx().allowResume();
		body.fire('click');
		await flush();
		expect(ctx().sources).toHaveLength(1);
		expect(ctx().sources[0]?.started).toBe(true);
	});

	it('drops a held event once it is 2 s old', async () => {
		FakeContext.startSuspended = true;
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now() - 500});
		await flush();
		vi.advanceTimersByTime(1600);
		ctx().allowResume();
		body.fire('keydown');
		await flush();
		expect(ctx().sources).toHaveLength(0);
	});

	it('shows the hold toast once for several held events', async () => {
		FakeContext.startSuspended = true;
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		await SoundboardPlaybackEngine.play({hash: HASH_B, url: URL_A, issuedAt: Date.now()});
		expect(mocks.createToast).toHaveBeenCalledTimes(1);
	});

	it('fetches through the desktop-wrapped URL without force-cache', async () => {
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		expect(mocks.wrap).toHaveBeenCalledWith(URL_A);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls[0]?.[0]).toBe(`desktop://${URL_A}`);
		expect(fetchMock.mock.calls[0]?.[1]).toBeUndefined();
	});

	it('keys the cache by hash, not by URL', async () => {
		await SoundboardPlaybackEngine.play({hash: HASH_A, url: URL_A, issuedAt: Date.now()});
		await SoundboardPlaybackEngine.play({
			hash: HASH_A,
			url: `${URL_A.replace(SIGNATURE, 'OTHERSIGNATURE0123456789abcdefghijklmnopqrs')}`,
			issuedAt: Date.now(),
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(ctx().sources).toHaveLength(2);
	});
});
