// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/platform/transport/RestTransport', () => ({http: {}}));
vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({Logger: class {}}));
vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: {message: string}) => ({id: descriptor.message, message: descriptor.message}),
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardGuildSounds', () => ({default: {upsert: vi.fn()}}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardSuggestions', () => ({default: {addMine: vi.fn()}}));

import {
	type SoundboardEditorDeps,
	SoundboardEditorFlow,
	type SoundboardPreviewPlayer,
} from '@app/features/tetatet/soundboard/editor/SoundboardEditorFlow';
import {SoundboardDecodeError} from '@app/features/tetatet/soundboard/editor/SoundboardFileValidation';
import {renderSoundboardClip} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

function makeSource(level = 0.3) {
	const data = new Float32Array(48_000 * 7);
	for (let i = 0; i < data.length; i++) data[i] = level * Math.sin((2 * Math.PI * 440 * i) / 48_000);
	return {sampleRate: 48_000, channels: [data]};
}

function setup(overrides: Partial<SoundboardEditorDeps> = {}, source = makeSource()) {
	let endPlayback: (() => void) | null = null;
	const player = {
		play: vi.fn(
			() =>
				new Promise<void>((resolve) => {
					endPlayback = resolve;
				}),
		),
		stop: vi.fn(() => endPlayback?.()),
		setGainRatio: vi.fn(),
		getElapsedSeconds: vi.fn(() => 0.5),
		dispose: vi.fn(),
	} satisfies SoundboardPreviewPlayer;
	const upload = vi.fn(async () => ({id: '1'}) as SoundboardSoundEntry);
	const deps: SoundboardEditorDeps = {
		decode: vi.fn(async () => source),
		render: vi.fn(renderSoundboardClip),
		upload,
		library: {add: vi.fn()},
		createPreviewPlayer: () => player,
		...overrides,
	};
	return {flow: new SoundboardEditorFlow(deps), player, upload, deps, finish: () => endPlayback?.()};
}

async function previewing(overrides: Partial<SoundboardEditorDeps> = {}, source = makeSource()) {
	const ctx = setup(overrides, source);
	await ctx.flow.selectFile(new File([new Uint8Array(4)], 'a.wav'));
	ctx.flow.setName('boom');
	ctx.flow.setTrim(0, 1);
	const pending = ctx.flow.preview();
	await vi.waitFor(() => expect(ctx.flow.getSnapshot().previewing).toBe(true));
	return {...ctx, pending};
}

describe('live gain during a preview', () => {
	beforeEach(() => vi.clearAllMocks());

	it('keeps playing and scales the output instead of stopping or restarting', async () => {
		const {flow, player, pending, finish} = await previewing();
		flow.setGain(6);
		expect(player.stop).not.toHaveBeenCalled();
		expect(player.play).toHaveBeenCalledTimes(1);
		expect(flow.getSnapshot().previewing).toBe(true);
		expect(flow.getSnapshot().gainDb).toBe(6);
		expect(player.setGainRatio).toHaveBeenCalledTimes(1);
		expect(player.setGainRatio.mock.calls[0]![0]).toBeCloseTo(10 ** (6 / 20), 5);
		flow.setGain(-6);
		expect(player.setGainRatio.mock.calls[1]![0]).toBeCloseTo(10 ** (-6 / 20), 5);
		expect(player.stop).not.toHaveBeenCalled();
		finish();
		await pending;
		expect(flow.getSnapshot().previewing).toBe(false);
	});

	it('caps the live boost so the peak stays under the limiter ceiling', async () => {
		const {flow, player, pending, finish} = await previewing({}, makeSource(0.85));
		flow.setGain(12);
		const ratio = player.setGainRatio.mock.calls[0]![0];
		expect(ratio).toBeLessThan(10 ** (12 / 20));
		expect(ratio * 0.85).toBeLessThanOrEqual(10 ** (-1 / 20) + 0.02);
		finish();
		await pending;
	});

	it('saves the exact file at the final gain, equal to a fresh render', async () => {
		const source = makeSource();
		const {flow, upload, pending, finish, deps} = await previewing({}, source);
		flow.setGain(9);
		finish();
		await pending;
		await flow.save();
		const sent = (upload.mock.calls[0] as unknown as [{audio: string}])[0].audio;
		const expected = await (
			await renderSoundboardClip({source, startSeconds: 0, endSeconds: 1, gainDb: 9})
		).wav.arrayBuffer();
		expect(Array.from(Uint8Array.from(atob(sent), (c) => c.charCodeAt(0)))).toEqual(
			Array.from(new Uint8Array(expected)),
		);
		expect(deps.render).toHaveBeenLastCalledWith(expect.objectContaining({gainDb: 9}));
	});

	it('does not touch the player when gain changes with nothing playing', async () => {
		const ctx = setup();
		await ctx.flow.selectFile(new File([new Uint8Array(4)], 'a.wav'));
		ctx.flow.setGain(3);
		expect(ctx.player.setGainRatio).not.toHaveBeenCalled();
	});

	it('stops the preview when the trim moves, and a new preview starts from the new start', async () => {
		const {flow, player, pending} = await previewing();
		flow.setTrim(0.5, 1.5);
		expect(player.stop).toHaveBeenCalled();
		expect(flow.getSnapshot().previewing).toBe(false);
		await pending;
		expect(flow.getSnapshot().previewing).toBe(false);
		const again = flow.preview();
		await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(2));
		expect(flow.getSnapshot().previewing).toBe(true);
		expect(flow.getSnapshot().startSeconds).toBe(0.5);
		player.stop();
		await again;
	});

	it('reports the elapsed time only while previewing, and resets after stop', async () => {
		const {flow, player, pending} = await previewing();
		expect(flow.getPreviewElapsedSeconds()).toBe(0.5);
		flow.stopPreview();
		await pending;
		expect(flow.getPreviewElapsedSeconds()).toBeNull();
		expect(player.getElapsedSeconds).toHaveBeenCalledTimes(1);
	});

	it('a stale play that settles after a newer one does not clear the newer previewing flag', async () => {
		const {flow, player, pending} = await previewing();
		flow.stopPreview();
		const second = flow.preview();
		await vi.waitFor(() => expect(player.play).toHaveBeenCalledTimes(2));
		await pending;
		expect(flow.getSnapshot().previewing).toBe(true);
		flow.stopPreview();
		await second;
	});

	it('stops and disposes the player on dispose', async () => {
		const {flow, player, pending} = await previewing();
		flow.dispose();
		await pending;
		expect(player.stop).toHaveBeenCalled();
		expect(player.dispose).toHaveBeenCalledTimes(1);
	});
});

describe('duration limits', () => {
	it('blocks save when the trim is over 5.2 s and says so', async () => {
		const {flow, upload} = setup();
		await flow.selectFile(new File([new Uint8Array(4)], 'a.wav'));
		flow.setName('boom');
		flow.setTrim(0, 5.3);
		await flow.save();
		expect(upload).not.toHaveBeenCalled();
		expect(flow.getSnapshot().errorKey).toBe('duration');
	});

	it('blocks save and preview when the trim is under 0.1 s', async () => {
		const {flow, upload, player} = setup();
		await flow.selectFile(new File([new Uint8Array(4)], 'a.wav'));
		flow.setName('boom');
		flow.setTrim(1, 1.05);
		await flow.save();
		await flow.preview();
		expect(upload).not.toHaveBeenCalled();
		expect(player.play).not.toHaveBeenCalled();
		expect(flow.getSnapshot().errorKey).toBe('duration');
	});

	it('allows exactly 5.2 s and exactly 0.1 s', async () => {
		const {flow, upload} = setup();
		await flow.selectFile(new File([new Uint8Array(4)], 'a.wav'));
		flow.setName('boom');
		flow.setTrim(0, 5.2);
		await flow.save();
		expect(upload).toHaveBeenCalledTimes(1);
		flow.setTrim(1, 1.1);
		await flow.save();
		expect(upload).toHaveBeenCalledTimes(2);
	});
});

describe('file rejection reasons', () => {
	const reasons = ['too_large', 'not_audio', 'empty', 'silent'] as const;
	for (const reason of reasons) {
		it(`maps a ${reason} rejection to its own error key`, async () => {
			const {flow} = setup({
				decode: async () => {
					throw new SoundboardDecodeError(reason);
				},
			});
			await flow.selectFile(new File([new Uint8Array(4)], 'a.wav'));
			expect(flow.getSnapshot().state).toBe('error');
			expect(flow.getSnapshot().errorKey).toBe(reason);
		});
	}

	it('maps decode and unsupported failures to unreadable', async () => {
		for (const reason of ['decode', 'unsupported'] as const) {
			const {flow} = setup({
				decode: async () => {
					throw new SoundboardDecodeError(reason);
				},
			});
			await flow.selectFile(new File([new Uint8Array(4)], 'a.wav'));
			expect(flow.getSnapshot().errorKey).toBe('unreadable');
		}
	});
});
