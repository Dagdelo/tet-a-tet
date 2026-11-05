// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	draftFromPolicy,
	isPolicyDirty,
	type SoundboardPolicyDraft,
	toPolicyUpdate,
	validatePolicyDraft,
} from '@app/features/tetatet/soundboard/settings/SoundboardPolicyFormState';
import {describe, expect, it} from 'vitest';

const saved: SoundboardPolicyDraft = {
	cooldown_s: 3,
	channel_limit_per_min: 10,
	allow_personal: true,
	allow_external: true,
	allow_suggestions: false,
};

describe('validatePolicyDraft', () => {
	it('accepts the cooldown bounds 0 and 60', () => {
		expect(validatePolicyDraft({...saved, cooldown_s: 0})).toEqual({});
		expect(validatePolicyDraft({...saved, cooldown_s: 60})).toEqual({});
	});

	it('rejects a cooldown of 61 and -1', () => {
		expect(validatePolicyDraft({...saved, cooldown_s: 61})).toEqual({cooldown_s: 'invalid'});
		expect(validatePolicyDraft({...saved, cooldown_s: -1})).toEqual({cooldown_s: 'invalid'});
	});

	it('accepts the channel limit bounds 1 and 30', () => {
		expect(validatePolicyDraft({...saved, channel_limit_per_min: 1})).toEqual({});
		expect(validatePolicyDraft({...saved, channel_limit_per_min: 30})).toEqual({});
	});

	it('rejects a channel limit of 0 and 31', () => {
		expect(validatePolicyDraft({...saved, channel_limit_per_min: 0})).toEqual({channel_limit_per_min: 'invalid'});
		expect(validatePolicyDraft({...saved, channel_limit_per_min: 31})).toEqual({channel_limit_per_min: 'invalid'});
	});

	it('rejects non-integers and NaN', () => {
		expect(validatePolicyDraft({...saved, cooldown_s: 2.5})).toEqual({cooldown_s: 'invalid'});
		expect(validatePolicyDraft({...saved, channel_limit_per_min: 2.5})).toEqual({channel_limit_per_min: 'invalid'});
		expect(validatePolicyDraft({...saved, cooldown_s: Number.NaN})).toEqual({cooldown_s: 'invalid'});
	});
});

describe('isPolicyDirty', () => {
	it('is false for an identical draft', () => {
		expect(isPolicyDirty(saved, {...saved})).toBe(false);
	});

	it('is true when any field differs', () => {
		expect(isPolicyDirty(saved, {...saved, cooldown_s: 4})).toBe(true);
		expect(isPolicyDirty(saved, {...saved, channel_limit_per_min: 11})).toBe(true);
		expect(isPolicyDirty(saved, {...saved, allow_personal: false})).toBe(true);
		expect(isPolicyDirty(saved, {...saved, allow_external: false})).toBe(true);
		expect(isPolicyDirty(saved, {...saved, allow_suggestions: true})).toBe(true);
	});
});

describe('toPolicyUpdate', () => {
	it('holds only the changed keys', () => {
		expect(toPolicyUpdate(saved, {...saved, cooldown_s: 5})).toEqual({cooldown_s: 5});
		expect(toPolicyUpdate(saved, {...saved, allow_personal: false})).toEqual({allow_personal: false});
		expect(
			toPolicyUpdate(saved, {
				cooldown_s: 0,
				channel_limit_per_min: 12,
				allow_personal: true,
				allow_external: true,
				allow_suggestions: false,
			}),
		).toEqual({
			cooldown_s: 0,
			channel_limit_per_min: 12,
		});
	});

	it('sends allow_suggestions alone when only that switch changed', () => {
		const draft = {...saved, allow_suggestions: true};
		expect(isPolicyDirty(saved, draft)).toBe(true);
		expect(toPolicyUpdate(saved, draft)).toEqual({allow_suggestions: true});
	});

	it('builds the draft from a policy with allow_suggestions', () => {
		expect(
			draftFromPolicy({
				cooldown_s: 3,
				channel_limit_per_min: 10,
				allow_personal: true,
				allow_external: true,
				allow_suggestions: true,
			}),
		).toEqual({...saved, allow_suggestions: true});
	});

	it('sends allow_external alone when only that switch changed', () => {
		const draft = {...saved, allow_external: false};
		expect(isPolicyDirty(saved, draft)).toBe(true);
		expect(toPolicyUpdate(saved, draft)).toEqual({allow_external: false});
	});

	it('is empty when nothing changed', () => {
		expect(toPolicyUpdate(saved, {...saved})).toEqual({});
	});
});
