// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	DUCK_RELEASE_MS,
	DuckingDecider,
	remoteSpeakers,
	VolumeDucker,
} from '@app/features/tetatet/watch_party/WatchPartyDucking';
import {describe, expect, it} from 'vitest';

function fakeVolume(initial: number) {
	return {
		volume: initial,
		getVolume() {
			return this.volume;
		},
		setVolume(volume: number) {
			this.volume = volume;
		},
	};
}

describe('DuckingDecider', () => {
	it('ducks while someone else speaks and releases after the delay', () => {
		const decider = new DuckingDecider();
		expect(decider.update(new Set(), true, 0).target).toBe('normal');
		expect(decider.update(new Set(['user_2_b']), true, 100).target).toBe('duck');
		const pending = decider.update(new Set(), true, 200);
		expect(pending).toEqual({target: 'duck', recheckAt: 100 + DUCK_RELEASE_MS});
		expect(decider.update(new Set(), true, 100 + DUCK_RELEASE_MS).target).toBe('normal');
	});

	it('keeps ducking when speech resumes inside the release delay', () => {
		const decider = new DuckingDecider();
		decider.update(new Set(['user_2_b']), true, 0);
		decider.update(new Set(), true, 300);
		decider.update(new Set(['user_3_c']), true, 500);
		expect(decider.update(new Set(), true, 700).target).toBe('duck');
		expect(decider.update(new Set(), true, 500 + DUCK_RELEASE_MS).target).toBe('normal');
	});

	it('does nothing when the toggle is off', () => {
		const decider = new DuckingDecider();
		decider.update(new Set(['user_2_b']), true, 0);
		expect(decider.update(new Set(['user_2_b']), false, 10)).toEqual({target: 'normal', recheckAt: null});
	});
});

describe('VolumeDucker', () => {
	it('lowers to 35% and restores', () => {
		const player = fakeVolume(80);
		const ducker = new VolumeDucker();
		ducker.apply(player, 'duck');
		expect(player.volume).toBe(28);
		ducker.apply(player, 'duck');
		expect(player.volume).toBe(28);
		ducker.apply(player, 'normal');
		expect(player.volume).toBe(80);
	});

	it('leaves a volume the user changed while ducked', () => {
		const player = fakeVolume(80);
		const ducker = new VolumeDucker();
		ducker.apply(player, 'duck');
		player.setVolume(60);
		ducker.apply(player, 'normal');
		expect(player.volume).toBe(60);
		expect(ducker.isDucked).toBe(false);
	});

	it('ignores local speech', () => {
		const decider = new DuckingDecider();
		const player = fakeVolume(50);
		const ducker = new VolumeDucker();
		const speakers = remoteSpeakers(['user_1_me'], 'user_1_me');
		ducker.apply(player, decider.update(speakers, true, 0).target);
		expect(player.volume).toBe(50);
		expect([...remoteSpeakers(['user_1_me', 'user_2_b'], 'user_1_me')]).toEqual(['user_2_b']);
	});
});
