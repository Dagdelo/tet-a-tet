// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/platform/transport/RestTransport', () => ({http: {}}));
vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({Logger: class {}}));
vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: {message: string}) => ({id: descriptor.message, message: descriptor.message}),
}));
const guildApi = vi.hoisted(() => ({
	uploadGuildSound: vi.fn(),
	suggestGuildSound: vi.fn(),
	upsert: vi.fn(),
	addMine: vi.fn(),
	personalAdd: vi.fn(),
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardSuggestions', () => ({
	default: {addMine: guildApi.addMine},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardGuildSounds', () => ({
	default: {upsert: guildApi.upsert},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardLibrary', () => ({
	default: {add: guildApi.personalAdd},
}));
vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', async (importOriginal) => ({
	...(await importOriginal<typeof import('@app/features/tetatet/soundboard/api/SoundboardApi')>()),
	uploadGuildSound: guildApi.uploadGuildSound,
	suggestGuildSound: guildApi.suggestGuildSound,
}));

import {
	createGuildEditorDeps,
	createSuggestionEditorDeps,
	type SoundboardEditorDeps,
	SoundboardEditorFlow,
	type SoundboardPreviewPlayer,
} from '@app/features/tetatet/soundboard/editor/SoundboardEditorFlow';
import {renderSoundboardClip} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {
	SOUNDBOARD_COMMUNITY_MAX_SOUNDS_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_MAX_COMMUNITY_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_MAX_MEMBER_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_NOT_NEEDED_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTIONS_DISABLED_ERROR_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

const entry = {id: '1300000000000000001', name: 'boom'} as SoundboardSoundEntry;

function makeSource() {
	const data = new Float32Array(48_000 * 2);
	for (let i = 0; i < data.length; i++) data[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / 48_000);
	return {sampleRate: 48_000, channels: [data]};
}

function setup(overrides: Partial<SoundboardEditorDeps> = {}) {
	const player: SoundboardPreviewPlayer & {played: Array<Blob>} = {
		played: [],
		play: vi.fn(async function (this: unknown, blob: Blob) {
			player.played.push(blob);
		}),
		stop: vi.fn(),
		setGainRatio: vi.fn(),
		getElapsedSeconds: vi.fn(() => null),
		dispose: vi.fn(),
	};
	const library = {add: vi.fn()};
	const upload = vi.fn(async () => entry);
	const deps: SoundboardEditorDeps = {
		decode: vi.fn(async () => makeSource()),
		render: renderSoundboardClip,
		upload,
		library,
		createPreviewPlayer: () => player,
		...overrides,
	};
	return {flow: new SoundboardEditorFlow(deps), player, library, upload, deps};
}

const file = new File([new Uint8Array(4)], 'clip.wav');

async function readyFlow(overrides: Partial<SoundboardEditorDeps> = {}) {
	const ctx = setup(overrides);
	await ctx.flow.selectFile(file);
	ctx.flow.setName('boom');
	return ctx;
}

function fromBase64(value: string): Uint8Array {
	return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

describe('SoundboardEditorFlow', () => {
	beforeEach(() => vi.clearAllMocks());

	it('goes idle -> decoding -> ready and defaults the trim to the first 2 s', async () => {
		const {flow} = setup();
		expect(flow.getSnapshot().state).toBe('idle');
		const pending = flow.selectFile(file);
		expect(flow.getSnapshot().state).toBe('decoding');
		await pending;
		expect(flow.getSnapshot().state).toBe('ready');
		expect(flow.getSnapshot().endSeconds).toBeCloseTo(2, 5);
	});

	it('maps a decode failure to the unreadable error', async () => {
		const {flow} = setup({
			decode: async () => {
				throw new Error('nope');
			},
		});
		await flow.selectFile(file);
		expect(flow.getSnapshot().state).toBe('error');
		expect(flow.getSnapshot().errorKey).toBe('unreadable');
	});

	it('previews the same Blob that save uploads', async () => {
		const {flow, player, upload} = await readyFlow();
		flow.setTrim(0, 1);
		flow.setGain(3);
		await flow.preview();
		expect(player.played).toHaveLength(1);
		const previewed = player.played[0]!;
		await flow.save();
		expect(upload).toHaveBeenCalledTimes(1);
		const sent = (upload.mock.calls[0] as unknown as [{audio: string}])[0].audio;
		const previewBytes = new Uint8Array(await previewed.arrayBuffer());
		expect(Array.from(fromBase64(sent))).toEqual(Array.from(previewBytes));
	});

	it('saves base64 without a data: prefix and adds the entry to the library', async () => {
		const {flow, library, upload} = await readyFlow();
		flow.setTrim(0, 1);
		flow.setEmoji('x');
		await flow.save();
		const req = (upload.mock.calls[0] as unknown as [{name: string; emoji?: string; audio: string}])[0];
		expect(req.name).toBe('boom');
		expect(req.emoji).toBe('x');
		expect(req.audio.startsWith('data:')).toBe(false);
		expect(new TextDecoder().decode(fromBase64(req.audio).subarray(0, 4))).toBe('RIFF');
		expect(library.add).toHaveBeenCalledWith(entry);
		expect(flow.getSnapshot().saved).toBe(true);
	});

	const failures: Array<[string, unknown, string]> = [
		['SOUNDBOARD_INVALID_AUDIO', {status: 400, body: {code: 'SOUNDBOARD_INVALID_AUDIO'}}, 'unreadable'],
		['MAX_SOUNDBOARD_SOUNDS', {status: 400, body: {code: 'MAX_SOUNDBOARD_SOUNDS'}}, 'max_sounds'],
		['a 500', {status: 500, body: {}}, 'save_failed'],
	];
	for (const [label, error, key] of failures) {
		it(`maps ${label} to ${key} and leaves the library unchanged`, async () => {
			const {flow, library} = await readyFlow({
				upload: async () => {
					throw error;
				},
			});
			flow.setTrim(0, 1);
			await flow.save();
			expect(flow.getSnapshot().state).toBe('error');
			expect(flow.getSnapshot().errorKey).toBe(key);
			expect(library.add).not.toHaveBeenCalled();
		});
	}

	it('maps a render duration error to the duration message', async () => {
		const {flow} = await readyFlow();
		flow.setTrim(0, 0.01);
		await flow.save();
		expect(flow.getSnapshot().errorKey).toBe('duration');
	});

	it('does not save without a name', async () => {
		const {flow, upload} = setup();
		await flow.selectFile(file);
		flow.setTrim(0, 1);
		await flow.save();
		expect(upload).not.toHaveBeenCalled();
	});

	it('dispose during decoding leaves no source once the decode settles', async () => {
		let resolveDecode!: (value: ReturnType<typeof makeSource>) => void;
		const closeSpy = vi.fn();
		const {flow, player} = setup({
			decode: () =>
				new Promise((resolve) => {
					resolveDecode = (value) => {
						closeSpy();
						resolve(value);
					};
				}),
		});
		const pending = flow.selectFile(file);
		flow.dispose();
		resolveDecode(makeSource());
		await pending;
		expect(flow.getSnapshot().state).toBe('decoding');
		expect(flow.getSnapshot().source).toBeNull();
		expect(player.dispose).not.toHaveBeenCalled();
	});

	it('dispose stops and closes the preview player', async () => {
		const {flow, player} = await readyFlow();
		flow.setTrim(0, 1);
		await flow.preview();
		flow.dispose();
		expect(player.stop).toHaveBeenCalled();
		expect(player.dispose).toHaveBeenCalledTimes(1);
	});

	it('discards a delayed render from a previous file and uploads the new file', async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let call = 0;
		const decode = vi.fn(async () => makeSource());
		const render = vi.fn(async (options: Parameters<typeof renderSoundboardClip>[0]) => {
			const n = ++call;
			if (n === 1) await gate;
			return renderSoundboardClip(options);
		});
		const {flow, upload} = await readyFlow({decode, render});
		flow.setTrim(0, 1);
		const slow = flow.preview();
		const second = makeSource();
		second.channels[0]!.fill(0.1);
		decode.mockResolvedValueOnce(second);
		await flow.selectFile(file);
		flow.setName('boom');
		flow.setTrim(0, 1);
		release();
		await slow;
		await flow.save();
		expect(render).toHaveBeenCalledTimes(2);
		expect(upload).toHaveBeenCalledTimes(1);
		const expected = await (
			await renderSoundboardClip({source: second, startSeconds: 0, endSeconds: 1, gainDb: 0})
		).wav.arrayBuffer();
		const sent = fromBase64((upload.mock.calls[0] as unknown as [{audio: string}])[0].audio);
		expect(Array.from(sent)).toEqual(Array.from(new Uint8Array(expected)));
	});

	it('ignores save while a preview render is in flight', async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const render = vi.fn(async (options: Parameters<typeof renderSoundboardClip>[0]) => {
			await gate;
			return renderSoundboardClip(options);
		});
		const {flow, upload} = await readyFlow({render});
		flow.setTrim(0, 1);
		const pending = flow.preview();
		await flow.save();
		expect(flow.getSnapshot().state).toBe('ready');
		release();
		await pending;
		expect(upload).not.toHaveBeenCalled();
		await flow.save();
		expect(upload).toHaveBeenCalledTimes(1);
	});

	it('does not start a second save or preview while saving', async () => {
		let release!: () => void;
		const gate = new Promise<SoundboardSoundEntry>((resolve) => {
			release = () => resolve(entry);
		});
		const slowUpload = vi.fn(() => gate);
		const {flow, player} = await readyFlow({upload: slowUpload});
		flow.setTrim(0, 1);
		const first = flow.save();
		await Promise.resolve();
		await flow.save();
		await flow.preview();
		release();
		await first;
		expect(slowUpload).toHaveBeenCalledTimes(1);
		expect(player.played).toHaveLength(0);
	});
});

describe('SoundboardEditorFlow guild target', () => {
	beforeEach(() => vi.clearAllMocks());

	it('uploads through the guild function and upserts into the guild store, never the personal library', async () => {
		guildApi.uploadGuildSound.mockResolvedValue(entry);
		const {flow} = await readyFlow(createGuildEditorDeps('g1'));
		flow.setTrim(0, 1);
		await flow.save();
		expect(guildApi.uploadGuildSound).toHaveBeenCalledTimes(1);
		expect(guildApi.uploadGuildSound.mock.calls[0]?.[0]).toBe('g1');
		expect(guildApi.upsert).toHaveBeenCalledWith('g1', entry);
		expect(guildApi.personalAdd).not.toHaveBeenCalled();
		expect(flow.getSnapshot().saved).toBe(true);
	});

	it('adds the saved entry to the guild store', () => {
		createGuildEditorDeps('g1').library.add(entry);
		expect(guildApi.upsert).toHaveBeenCalledWith('g1', entry);
	});

	it('maps MAX_SOUNDBOARD_SOUNDS to the community message', async () => {
		const {flow} = await readyFlow({
			...createGuildEditorDeps('g1'),
			upload: async () => {
				throw {status: 400, body: {code: 'MAX_SOUNDBOARD_SOUNDS'}};
			},
		});
		flow.setTrim(0, 1);
		await flow.save();
		expect(flow.getSnapshot().errorKey).toBe('max_sounds');
		expect(flow.getSnapshot().errorMessage).toBe(SOUNDBOARD_COMMUNITY_MAX_SOUNDS_DESCRIPTOR);
	});

	it('maps SOUNDBOARD_MISSING_PERMISSION to the permission message', async () => {
		const {flow} = await readyFlow({
			...createGuildEditorDeps('g1'),
			upload: async () => {
				throw {status: 403, body: {code: 'SOUNDBOARD_MISSING_PERMISSION'}};
			},
		});
		flow.setTrim(0, 1);
		await flow.save();
		expect(flow.getSnapshot().errorKey).toBe('permission');
		expect(flow.getSnapshot().errorMessage).toBe(SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR);
	});

	it('adds no suggestion wording to the personal target', async () => {
		const {flow} = await readyFlow({
			upload: async () => {
				throw {status: 400, body: {code: 'MAX_SOUNDBOARD_SUGGESTIONS', scope: 'member'}};
			},
		});
		flow.setTrim(0, 1);
		await flow.save();
		expect(flow.getSnapshot().errorMessage).toBeNull();
	});

	it('keeps the personal target on the generic permission error', async () => {
		const {flow} = await readyFlow({
			upload: async () => {
				throw {status: 403, body: {code: 'SOUNDBOARD_MISSING_PERMISSION'}};
			},
		});
		flow.setTrim(0, 1);
		await flow.save();
		expect(flow.getSnapshot().errorKey).toBe('save_failed');
		expect(flow.getSnapshot().errorMessage).toBeNull();
	});
});

describe('SoundboardEditorFlow suggestion target', () => {
	const sent = {
		sound: entry,
		status: 'pending',
		suggested_at: '2026-01-01T00:00:00.000Z',
		reviewed_by: null,
		reviewed_at: null,
		reason: null,
	};

	beforeEach(() => vi.clearAllMocks());

	async function failWith(status: number, body: Record<string, unknown>) {
		const {flow} = await readyFlow({
			...createSuggestionEditorDeps('g1', 'c1'),
			upload: async () => {
				throw {status, body};
			},
		});
		flow.setTrim(0, 1);
		await flow.save();
		return flow.getSnapshot();
	}

	it('suggests with the channel id, takes the sound and adds the sent entry to mine', async () => {
		guildApi.suggestGuildSound.mockResolvedValue(sent);
		const {flow} = await readyFlow(createSuggestionEditorDeps('g1', 'c1'));
		flow.setTrim(0, 1);
		await flow.save();
		expect(guildApi.suggestGuildSound).toHaveBeenCalledTimes(1);
		expect(guildApi.suggestGuildSound.mock.calls[0]?.[0]).toBe('g1');
		expect(guildApi.suggestGuildSound.mock.calls[0]?.[1]).toMatchObject({name: 'boom', channel_id: 'c1'});
		expect(guildApi.addMine).toHaveBeenCalledWith('g1', sent);
		expect(guildApi.upsert).not.toHaveBeenCalled();
		expect(guildApi.uploadGuildSound).not.toHaveBeenCalled();
		expect(flow.getSnapshot().saved).toBe(true);
	});

	it('builds a pending entry when the library is handed a sound that was not sent here', () => {
		createSuggestionEditorDeps('g1', 'c1').library.add(entry);
		expect(guildApi.addMine).toHaveBeenCalledWith('g1', expect.objectContaining({sound: entry, status: 'pending'}));
	});

	it('shows the member-limit message', async () => {
		const snapshot = await failWith(400, {code: 'MAX_SOUNDBOARD_SUGGESTIONS', scope: 'member', max: 3});
		expect(snapshot.errorKey).toBe('max_sounds');
		expect(snapshot.errorMessage).toBe(SOUNDBOARD_SUGGESTION_MAX_MEMBER_ERROR_DESCRIPTOR);
	});

	it('shows the community-limit message', async () => {
		const snapshot = await failWith(400, {code: 'MAX_SOUNDBOARD_SUGGESTIONS', scope: 'community', max: 20});
		expect(snapshot.errorKey).toBe('max_sounds');
		expect(snapshot.errorMessage).toBe(SOUNDBOARD_SUGGESTION_MAX_COMMUNITY_ERROR_DESCRIPTOR);
	});

	it('shows the disabled message as a permission error', async () => {
		const snapshot = await failWith(403, {code: 'SOUNDBOARD_SUGGESTIONS_DISABLED'});
		expect(snapshot.errorKey).toBe('permission');
		expect(snapshot.errorMessage).toBe(SOUNDBOARD_SUGGESTIONS_DISABLED_ERROR_DESCRIPTOR);
	});

	it('shows the not-needed message as a permission error', async () => {
		const snapshot = await failWith(400, {code: 'SOUNDBOARD_SUGGESTION_NOT_NEEDED'});
		expect(snapshot.errorKey).toBe('permission');
		expect(snapshot.errorMessage).toBe(SOUNDBOARD_SUGGESTION_NOT_NEEDED_ERROR_DESCRIPTOR);
	});

	it('falls back to the community permission message for a missing permission', async () => {
		const snapshot = await failWith(403, {code: 'SOUNDBOARD_MISSING_PERMISSION'});
		expect(snapshot.errorKey).toBe('permission');
		expect(snapshot.errorMessage).toBe(SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR);
	});

	it('does not carry a suggestion message into a later unrelated error', async () => {
		let attempt = 0;
		const {flow} = await readyFlow({
			...createSuggestionEditorDeps('g1', 'c1'),
			upload: async () => {
				attempt++;
				throw attempt === 1
					? {status: 403, body: {code: 'SOUNDBOARD_SUGGESTIONS_DISABLED'}}
					: {status: 500, body: {code: 'SOUNDBOARD_UNAVAILABLE'}};
			},
		});
		flow.setTrim(0, 1);
		await flow.save();
		await flow.save();
		expect(flow.getSnapshot().errorKey).toBe('save_failed');
		expect(flow.getSnapshot().errorMessage).toBeNull();
	});
});
