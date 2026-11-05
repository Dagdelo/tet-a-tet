// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	clampEntranceSoundVolume,
	migrateEntranceSoundOverrides,
	resolveEntranceSoundVolume,
} from '@app/features/tetatet/entrance_sound/EntranceSoundVolume';
import {describe, expect, it} from 'vitest';

describe('resolveEntranceSoundVolume', () => {
	const masters = [0, 50, 100, 200];
	const overrides = [null, 0, 30, 100, 200];

	it('uses the master volume when nothing is set for the person', () => {
		for (const masterPercent of masters) {
			expect(resolveEntranceSoundVolume({masterPercent, overridePercent: null, muted: false})).toBe(masterPercent);
		}
	});

	it('replaces the master volume with the person value instead of multiplying', () => {
		expect(resolveEntranceSoundVolume({masterPercent: 50, overridePercent: 150, muted: false})).toBe(150);
		expect(resolveEntranceSoundVolume({masterPercent: 200, overridePercent: 30, muted: false})).toBe(30);
		expect(resolveEntranceSoundVolume({masterPercent: 0, overridePercent: 100, muted: false})).toBe(100);
	});

	it('treats an override of 0 as set, not as unset', () => {
		expect(resolveEntranceSoundVolume({masterPercent: 100, overridePercent: 0, muted: false})).toBe(0);
	});

	it('lets mute win over every master and override value', () => {
		for (const masterPercent of masters) {
			for (const overridePercent of overrides) {
				expect(resolveEntranceSoundVolume({masterPercent, overridePercent, muted: true})).toBe(0);
			}
		}
	});

	it('keeps the result inside 0 to 200', () => {
		expect(resolveEntranceSoundVolume({masterPercent: 999, overridePercent: null, muted: false})).toBe(200);
		expect(resolveEntranceSoundVolume({masterPercent: 100, overridePercent: -5, muted: false})).toBe(0);
		expect(resolveEntranceSoundVolume({masterPercent: Number.NaN, overridePercent: null, muted: false})).toBe(100);
	});
});

describe('clampEntranceSoundVolume', () => {
	it('rounds and clamps', () => {
		expect(clampEntranceSoundVolume(49.6)).toBe(50);
		expect(clampEntranceSoundVolume(-1)).toBe(0);
		expect(clampEntranceSoundVolume(250)).toBe(200);
		expect(clampEntranceSoundVolume(Number.POSITIVE_INFINITY)).toBe(100);
	});
});

describe('migrateEntranceSoundOverrides', () => {
	it('keeps a stored value other than 100 as an explicit override', () => {
		expect(migrateEntranceSoundOverrides({a: 40, b: 0, c: 180})).toEqual({a: 40, b: 0, c: 180});
	});

	it('turns a stored 100 into unset', () => {
		expect(migrateEntranceSoundOverrides({a: 100, b: 40})).toEqual({b: 40});
	});

	it('drops values that are not finite numbers', () => {
		const stored = {a: Number.NaN, b: '70', c: null, d: 60} as unknown as Record<string, number>;
		expect(migrateEntranceSoundOverrides(stored)).toEqual({d: 60});
	});

	it('clamps out-of-range values and unsets only an exact 100', () => {
		expect(migrateEntranceSoundOverrides({a: 400, b: -20, c: 100.2, d: 99.6, e: 100})).toEqual({
			a: 200,
			b: 0,
			c: 100.2,
			d: 99.6,
		});
	});

	it('does not change an empty map', () => {
		expect(migrateEntranceSoundOverrides({})).toEqual({});
	});
});
