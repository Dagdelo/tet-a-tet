// SPDX-License-Identifier: AGPL-3.0-or-later

import {runInAction} from 'mobx';
import {afterAll, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	ensureContext: vi.fn(),
	ensureSample: vi.fn(),
	syncStart: vi.fn(),
}));

const state = vi.hoisted(() => ({
	media: null as null | {connected: boolean; channelId: string | null; connectionId: string | null},
	flag: null as null | {on: boolean},
}));

vi.mock('@app/features/tetatet/soundboard/state/SoundboardSessionSync', () => ({
	startSoundboardSessionSync: mocks.syncStart,
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardFlag', async () => {
	const {observable: obs} = await import('mobx');
	state.flag = obs({on: true});
	return {isSoundboardEnabled: () => state.flag?.on ?? false};
});
vi.mock('@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine', () => ({
	default: {ensureContext: mocks.ensureContext},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardServerClock', () => ({
	default: {ensureSample: mocks.ensureSample},
}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', async () => {
	const {observable: obs} = await import('mobx');
	state.media = obs({connected: false, channelId: null as string | null, connectionId: null as string | null});
	return {default: state.media};
});

vi.stubGlobal('window', {});
await import('@app/features/tetatet/soundboard/playback/SoundboardCallSession');
const {default: SoundboardSpeaking} = await import('@app/features/tetatet/soundboard/speaking/SoundboardSpeaking');

describe('soundboard call session start without a picker button', () => {
	afterAll(() => vi.unstubAllGlobals());

	it('starts when the call connects, once per connection, and not with the flag off', () => {
		expect(mocks.ensureContext).not.toHaveBeenCalled();
		runInAction(() => {
			Object.assign(state.media as object, {connected: true, channelId: '300', connectionId: 'a'});
		});
		expect(mocks.ensureContext).toHaveBeenCalledTimes(1);
		runInAction(() => {
			(state.flag as {on: boolean}).on = false;
			(state.flag as {on: boolean}).on = true;
		});
		expect(mocks.ensureContext).toHaveBeenCalledTimes(1);
		runInAction(() => {
			(state.media as {connectionId: string}).connectionId = 'b';
		});
		expect(mocks.ensureContext).toHaveBeenCalledTimes(2);
		runInAction(() => {
			(state.flag as {on: boolean}).on = false;
			(state.media as {connectionId: string}).connectionId = 'c';
		});
		expect(mocks.ensureContext).toHaveBeenCalledTimes(2);
	});

	it('clears the speaking ring on leave and on reconnect, and a late end does not hit the next call', () => {
		runInAction(() => {
			Object.assign(state.media as object, {connected: true, channelId: '300', connectionId: 'r1'});
			(state.flag as {on: boolean}).on = true;
		});
		const end = SoundboardSpeaking.begin('100');
		expect(SoundboardSpeaking.isSpeaking('100')).toBe(true);
		runInAction(() => {
			(state.media as {connectionId: string}).connectionId = 'r2';
		});
		expect(SoundboardSpeaking.isSpeaking('100')).toBe(false);
		const second = SoundboardSpeaking.begin('100');
		end();
		expect(SoundboardSpeaking.isSpeaking('100')).toBe(true);
		runInAction(() => {
			(state.media as {connected: boolean}).connected = false;
		});
		expect(SoundboardSpeaking.isSpeaking('100')).toBe(false);
		second();
	});
});
