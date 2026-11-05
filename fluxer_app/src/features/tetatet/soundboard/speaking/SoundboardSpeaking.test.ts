// SPDX-License-Identifier: AGPL-3.0-or-later

import {autorun} from 'mobx';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug = vi.fn();
		info = vi.fn();
		warn = vi.fn();
		error = vi.fn();
	},
}));

import type {VoiceState} from '@app/features/gateway/types/GatewayVoiceTypes';
import SoundboardSpeaking, {trackSpeakingPlay} from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';
import {
	resolveVoiceParticipantDisplayState,
	resolveVoiceParticipantSpeaking,
} from '@app/features/voice/components/VoiceParticipantDisplayState';

function voiceState(userId: string, overrides: Partial<VoiceState> = {}): VoiceState {
	return {user_id: userId, channel_id: '300', self_mute: false, mute: false, ...overrides} as VoiceState;
}

function resolve(
	userId: string,
	participant: {isSpeaking?: boolean; isAudioLevelSpeaking?: boolean} | null,
	state: VoiceState | null = voiceState(userId),
): boolean {
	return resolveVoiceParticipantSpeaking({
		participant,
		voiceState: state,
		isLocalConnection: false,
		localSelfMute: false,
		permissionMuted: false,
	});
}

describe('SoundboardSpeaking store', () => {
	afterEach(() => SoundboardSpeaking.clear());

	it('counts overlapping plays per user and ends each exactly once', () => {
		const a = SoundboardSpeaking.begin('1');
		const b = SoundboardSpeaking.begin('1');
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(true);
		a();
		a();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(true);
		b();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(false);
	});

	it('ignores empty user ids', () => {
		expect(SoundboardSpeaking.isSpeaking(null)).toBe(false);
		expect(SoundboardSpeaking.isSpeaking(undefined)).toBe(false);
		expect(SoundboardSpeaking.isSpeaking('')).toBe(false);
	});

	it('clear drops every play and makes later ends harmless', () => {
		const end = SoundboardSpeaking.begin('1');
		SoundboardSpeaking.begin('2');
		SoundboardSpeaking.clear();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(false);
		expect(SoundboardSpeaking.isSpeaking('2')).toBe(false);
		const next = SoundboardSpeaking.begin('1');
		end();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(true);
		next();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(false);
	});

	it('notifies observers on start and end and moves the version', () => {
		const seen: Array<boolean> = [];
		const dispose = autorun(() => seen.push(SoundboardSpeaking.isSpeaking('1')));
		const before = SoundboardSpeaking.version;
		const end = SoundboardSpeaking.begin('1');
		end();
		dispose();
		expect(seen).toEqual([false, true, false]);
		expect(SoundboardSpeaking.version).toBe(before + 2);
	});

	it('trackSpeakingPlay rings between start and end and restarts cleanly', () => {
		const play = trackSpeakingPlay('1');
		play.onEnded();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(false);
		play.onStarted();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(true);
		play.onStarted();
		play.onEnded();
		expect(SoundboardSpeaking.isSpeaking('1')).toBe(false);
	});
});

describe('speaking resolver with the soundboard signal', () => {
	afterEach(() => SoundboardSpeaking.clear());

	it('shows speaking while a play is active and returns to the real state after', () => {
		const participant = {isSpeaking: false, isAudioLevelSpeaking: false};
		expect(resolve('1', participant)).toBe(false);
		const end = SoundboardSpeaking.begin('1');
		expect(resolve('1', participant)).toBe(true);
		expect(resolve('2', participant)).toBe(false);
		end();
		expect(resolve('1', participant)).toBe(false);
	});

	it('shows speaking for a self-muted or guild-muted user who plays a sound', () => {
		const end = SoundboardSpeaking.begin('1');
		expect(resolve('1', null, voiceState('1', {self_mute: true}))).toBe(true);
		expect(resolve('1', null, voiceState('1', {mute: true}))).toBe(true);
		end();
		expect(resolve('1', null, voiceState('1', {self_mute: true}))).toBe(false);
	});

	it('falls back to the participant user id when there is no voice state', () => {
		const end = SoundboardSpeaking.begin('1');
		expect(resolve('1', {isSpeaking: false}, null)).toBe(false);
		expect(
			resolveVoiceParticipantSpeaking({
				participant: {userId: '1'},
				voiceState: null,
				isLocalConnection: false,
				localSelfMute: false,
				permissionMuted: false,
			}),
		).toBe(true);
		end();
	});

	it('keeps the real ring on when the user also talks, and after the sound ends', () => {
		const participant = {isSpeaking: true, isAudioLevelSpeaking: false};
		const end = SoundboardSpeaking.begin('1');
		expect(resolve('1', participant)).toBe(true);
		end();
		expect(resolve('1', participant)).toBe(true);
	});

	it('does not write to the participant snapshot or the other display fields', () => {
		const participant = Object.freeze({isSpeaking: false, isAudioLevelSpeaking: false, userId: '1'});
		const state = voiceState('1');
		const before = JSON.stringify([participant, state]);
		const end = SoundboardSpeaking.begin('1');
		const display = resolveVoiceParticipantDisplayState({
			participant,
			voiceState: state,
			isLocalConnection: false,
			localSelfMute: true,
			permissionMuted: false,
		});
		expect(display.speaking).toBe(true);
		expect(display.selfMute).toBe(false);
		expect(display.selfDeaf).toBe(false);
		expect(JSON.stringify([participant, state])).toBe(before);
		end();
	});
});
