// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	buildPickerSections,
	pickerEntryUrl,
	pickerFooterActions,
	pickerPrefetchOrder,
	pickerView,
} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSections';
import {SOUNDBOARD_URL_TTL_SECONDS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {describe, expect, it} from 'vitest';

function entry(id: string, overrides: Partial<SoundboardSoundEntry> = {}): SoundboardSoundEntry {
	return {id, name: `s${id}`, hash: 'a'.repeat(64), ...overrides} as SoundboardSoundEntry;
}

const DEFAULTS = [entry('d1'), entry('d2')];
const PERSONAL = [entry('p1'), entry('p2')];

describe('buildPickerSections', () => {
	it('gives defaults then personal in a guild with defaults', () => {
		const sections = buildPickerSections({defaults: DEFAULTS, personal: PERSONAL}, {isGuild: true});
		expect(sections.map((s) => s.key)).toEqual(['defaults', 'personal']);
		expect(sections[0].sounds).toEqual(DEFAULTS);
		expect(sections[1].sounds).toEqual(PERSONAL);
	});

	it('gives personal only in a guild without defaults', () => {
		expect(buildPickerSections({defaults: [], personal: PERSONAL}, {isGuild: true}).map((s) => s.key)).toEqual([
			'personal',
		]);
		expect(buildPickerSections({personal: PERSONAL}, {isGuild: true}).map((s) => s.key)).toEqual(['personal']);
	});

	it('never gives defaults in a DM', () => {
		const sections = buildPickerSections({defaults: DEFAULTS, personal: PERSONAL}, {isGuild: false});
		expect(sections.map((s) => s.key)).toEqual(['personal']);
	});

	it('allows adding only on personal', () => {
		const sections = buildPickerSections({defaults: DEFAULTS, personal: PERSONAL}, {isGuild: true});
		expect(sections.map((s) => [s.key, s.allowAdd])).toEqual([
			['defaults', false],
			['personal', true],
		]);
	});
});

describe('buildPickerSections with every section', () => {
	const PINNED = [entry('n1')];
	const TRENDING = [entry('t1')];
	const FAVORITES = [entry('f1')];
	const all = {pinned: PINNED, trending: TRENDING, defaults: DEFAULTS, favorites: FAVORITES, personal: PERSONAL};

	it('gives all five sections in order', () => {
		const sections = buildPickerSections(all, {isGuild: true});
		expect(sections.map((s) => s.key)).toEqual(['pinned', 'trending', 'defaults', 'favorites', 'personal']);
		expect(sections.map((s) => s.allowAdd)).toEqual([false, false, false, false, true]);
	});

	it('leaves out empty pinned, trending and favorites', () => {
		const sections = buildPickerSections(
			{pinned: [], trending: [], defaults: DEFAULTS, favorites: [], personal: PERSONAL},
			{isGuild: true},
		);
		expect(sections.map((s) => s.key)).toEqual(['defaults', 'personal']);
	});

	it('keeps personal when it is empty', () => {
		expect(buildPickerSections({personal: []}, {isGuild: true}).map((s) => s.key)).toEqual(['personal']);
		expect(buildPickerSections({...all, personal: []}, {isGuild: true}).map((s) => s.key)).toEqual([
			'pinned',
			'trending',
			'defaults',
			'favorites',
			'personal',
		]);
	});

	it('keeps pinned, trending and favorites in a DM', () => {
		const sections = buildPickerSections(all, {isGuild: false});
		expect(sections.map((s) => s.key)).toEqual(['pinned', 'trending', 'favorites', 'personal']);
	});
});

describe('buildPickerSections with personal disabled', () => {
	it('keeps defaults and disables only the personal section', () => {
		const sections = buildPickerSections(
			{defaults: DEFAULTS, personal: PERSONAL},
			{isGuild: true, personalAllowed: false},
		);
		expect(sections.map((s) => s.key)).toEqual(['defaults', 'personal']);
		expect(sections[0].sounds).toEqual(DEFAULTS);
		expect(sections[0].disabled).toBeUndefined();
		expect(sections[1]).toEqual({key: 'personal', sounds: [], allowAdd: false, disabled: true});
	});
});

describe('pickerPrefetchOrder', () => {
	it('puts defaults first and caps personal at 16', () => {
		const personal = Array.from({length: 20}, (_, i) => entry(`p${i}`));
		const order = pickerPrefetchOrder({defaults: DEFAULTS, personal}, {isGuild: true});
		expect(order.map((e) => e.id)).toEqual(['d1', 'd2', ...personal.slice(0, 16).map((e) => e.id)]);
		expect(order).toHaveLength(18);
	});

	it('orders pinned, defaults, trending, then 16 of favorites and personal together', () => {
		const favorites = Array.from({length: 10}, (_, i) => entry(`f${i}`));
		const personal = Array.from({length: 10}, (_, i) => entry(`p${i}`));
		const order = pickerPrefetchOrder(
			{pinned: [entry('n1')], trending: [entry('t1')], defaults: DEFAULTS, favorites, personal},
			{isGuild: true},
		);
		expect(order.map((e) => e.id)).toEqual([
			'n1',
			'd1',
			'd2',
			't1',
			...favorites.map((e) => e.id),
			...personal.slice(0, 6).map((e) => e.id),
		]);
	});

	it('skips defaults in a DM', () => {
		const order = pickerPrefetchOrder({defaults: DEFAULTS, personal: PERSONAL}, {isGuild: false});
		expect(order.map((e) => e.id)).toEqual(['p1', 'p2']);
	});
});

describe('pickerEntryUrl', () => {
	const openedAt = 1_000_000;
	const expiresAt = openedAt + SOUNDBOARD_URL_TTL_SECONDS * 1000;
	const sound = entry('d1', {url: 'https://media.example/d1.wav', url_expires_at: expiresAt});

	it('gives the URL at open time', () => {
		expect(pickerEntryUrl(sound, openedAt)).toBe(sound.url);
	});

	it('gives the URL 31 s before expiry', () => {
		expect(pickerEntryUrl(sound, expiresAt - 31_000)).toBe(sound.url);
	});

	it('gives null 29 s before expiry', () => {
		expect(pickerEntryUrl(sound, expiresAt - 29_000)).toBeNull();
	});

	it('gives null once the picker stayed open past the TTL', () => {
		expect(pickerEntryUrl(sound, openedAt + SOUNDBOARD_URL_TTL_SECONDS * 1000 + 1)).toBeNull();
	});

	it('gives null for an entry without a url', () => {
		expect(pickerEntryUrl(entry('d2', {url_expires_at: expiresAt}), openedAt)).toBeNull();
	});
});

describe('pickerView', () => {
	const base = {
		hasDefaults: false,
		pickerFailed: false,
		personalAllowed: true,
		libraryLoaded: true,
		libraryFailed: false,
		personalCount: 0,
	};

	it('shows loaded defaults while the personal library is still loading', () => {
		expect(pickerView({...base, hasDefaults: true, libraryLoaded: false})).toEqual({
			view: 'ready',
			personal: 'loading',
		});
	});

	it('keeps loaded defaults when the personal library fails with no sounds', () => {
		expect(pickerView({...base, hasDefaults: true, libraryLoaded: false, libraryFailed: true})).toEqual({
			view: 'ready',
			personal: 'failed',
		});
	});

	it('ignores the personal library state when personal sounds are disabled', () => {
		expect(
			pickerView({...base, hasDefaults: true, personalAllowed: false, libraryLoaded: false, libraryFailed: true}),
		).toEqual({view: 'ready', personal: 'ready'});
		expect(pickerView({...base, personalAllowed: false, libraryLoaded: false})).toEqual({
			view: 'ready',
			personal: 'ready',
		});
	});

	it('falls back to the full-picker states when there are no defaults', () => {
		expect(pickerView({...base, libraryLoaded: false}).view).toBe('loading');
		expect(pickerView({...base, libraryFailed: true}).view).toBe('error');
		expect(pickerView({...base, pickerFailed: true}).view).toBe('error');
		expect(pickerView({...base, pickerFailed: true, personalCount: 2}).view).toBe('ready');
	});
});

describe('pickerFooterActions', () => {
	it('shows only report in a DM', () => {
		expect(pickerFooterActions({suggestions_allowed: true}, false)).toEqual({
			report: true,
			suggest: false,
			mine: false,
		});
		expect(pickerFooterActions(null, false)).toEqual({report: true, suggest: false, mine: false});
	});

	it('shows neither extra action when an older API omits the field', () => {
		expect(pickerFooterActions({}, true)).toEqual({report: true, suggest: false, mine: false});
		expect(pickerFooterActions(null, true)).toEqual({report: true, suggest: false, mine: false});
	});

	it('shows only "your suggestions" when suggestions are not allowed', () => {
		expect(pickerFooterActions({suggestions_allowed: false}, true)).toEqual({report: true, suggest: false, mine: true});
	});

	it('shows both when suggestions are allowed', () => {
		expect(pickerFooterActions({suggestions_allowed: true}, true)).toEqual({report: true, suggest: true, mine: true});
	});
});
