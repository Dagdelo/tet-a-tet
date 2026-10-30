// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	compareClaims,
	compareIdentities,
	electHost,
	isGenWithinStep,
} from '@app/features/tetatet/watch_party/WatchPartyElection';
import {describe, expect, it} from 'vitest';

describe('electHost', () => {
	const members = ['user_3_c', 'user_1_a', 'user_2_b'];

	it('picks the lowest present member', () => {
		expect(electHost(members, new Set(members), new Set())).toBe('user_1_a');
	});

	it('skips departed and absent members', () => {
		expect(electHost(members, new Set(members), new Set(['user_1_a']))).toBe('user_2_b');
		expect(electHost(members, new Set(['user_3_c']), new Set())).toBe('user_3_c');
	});

	it('never picks someone who is not a member', () => {
		expect(electHost(['user_5_e'], new Set(['user_0_z', 'user_5_e']), new Set())).toBe('user_5_e');
	});

	it('returns null when nobody is left', () => {
		expect(electHost(members, new Set(), new Set())).toBeNull();
		expect(electHost([], new Set(members), new Set())).toBeNull();
	});

	it('orders identities by code unit, not by locale', () => {
		expect(compareIdentities('user_10_a', 'user_9_a')).toBe(-1);
		expect(compareIdentities('user_1_B', 'user_1_a')).toBe(-1);
		expect(compareIdentities('user_1_a', 'user_1_a')).toBe(0);
	});
});

describe('compareClaims', () => {
	const base = {sid: 'BBBBBBBBBBBBBBBB', gen: 2, host: 'user_2_b'};

	it('prefers the higher gen', () => {
		expect(compareClaims({...base, gen: 3}, base)).toBeGreaterThan(0);
		expect(compareClaims({...base, gen: 1, host: 'user_1_a'}, base)).toBeLessThan(0);
	});

	it('prefers the lower host on the same gen, across sids', () => {
		expect(compareClaims({...base, host: 'user_1_a', sid: 'ZZZZZZZZZZZZZZZZ'}, base)).toBeGreaterThan(0);
		expect(compareClaims({...base, host: 'user_3_c'}, base)).toBeLessThan(0);
	});

	it('falls back to the lower sid', () => {
		expect(compareClaims({...base, sid: 'AAAAAAAAAAAAAAAA'}, base)).toBeGreaterThan(0);
		expect(compareClaims({...base, sid: 'CCCCCCCCCCCCCCCC'}, base)).toBeLessThan(0);
		expect(compareClaims(base, base) > 0).toBe(false);
	});

	it('is antisymmetric, so both sides agree on the winner', () => {
		const a = {sid: 'AAAAAAAAAAAAAAAA', gen: 1, host: 'user_2_b'};
		const b = {sid: 'BBBBBBBBBBBBBBBB', gen: 1, host: 'user_1_a'};
		expect(compareClaims(a, b)).toBeLessThan(0);
		expect(compareClaims(b, a)).toBeGreaterThan(0);
	});
});

describe('isGenWithinStep', () => {
	it('accepts at most two steps above the held gen', () => {
		expect(isGenWithinStep(5, 3)).toBe(true);
		expect(isGenWithinStep(6, 3)).toBe(false);
		expect(isGenWithinStep(1, 3)).toBe(true);
	});
});
