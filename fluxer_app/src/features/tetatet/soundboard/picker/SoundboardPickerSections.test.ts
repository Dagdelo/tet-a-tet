// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	buildPickerSections,
	matchesSoundQuery,
	mergeRecentPlays,
	normalizeSoundQuery,
	pickerEntryUrl,
	pickerFooterActions,
	pickerPrefetchOrder,
	pickerView,
	sortPickerSounds,
} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSections';
import {SOUNDBOARD_URL_TTL_SECONDS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {describe, expect, it} from 'vitest';

function entry(id: string, overrides: Partial<SoundboardSoundEntry> = {}): SoundboardSoundEntry {
	return {id, name: `s${id}`, hash: 'a'.repeat(64), ...overrides} as SoundboardSoundEntry;
}

const ids = (sounds: ReadonlyArray<SoundboardSoundEntry>) => sounds.map((s) => s.id);

const COMMUNITY = [entry('c1'), entry('c2')];
const PERSONAL = [entry('p1'), entry('p2')];

describe('buildPickerSections', () => {
	it('gives community then personal in a guild', () => {
		const {sections, noMatches} = buildPickerSections({community: COMMUNITY, personal: PERSONAL}, {isGuild: true});
		expect(sections.map((s) => s.key)).toEqual(['community', 'personal']);
		expect(ids(sections[0].sounds)).toEqual(['c1', 'c2']);
		expect(ids(sections[1].sounds)).toEqual(['p1', 'p2']);
		expect(noMatches).toBe(false);
	});

	it('gives personal only in a guild without community sounds', () => {
		expect(
			buildPickerSections({community: [], personal: PERSONAL}, {isGuild: true}).sections.map((s) => s.key),
		).toEqual(['personal']);
		expect(buildPickerSections({personal: PERSONAL}, {isGuild: true}).sections.map((s) => s.key)).toEqual(['personal']);
	});

	it('never gives community in a DM', () => {
		const {sections} = buildPickerSections({community: COMMUNITY, personal: PERSONAL}, {isGuild: false});
		expect(sections.map((s) => s.key)).toEqual(['personal']);
	});

	it('gives all four sections in order and allows adding only on personal', () => {
		const input = {pinned: [entry('n1')], community: COMMUNITY, favorites: [entry('f1')], personal: PERSONAL};
		const {sections} = buildPickerSections(input, {isGuild: true});
		expect(sections.map((s) => [s.key, s.allowAdd])).toEqual([
			['pinned', false],
			['community', false],
			['favorites', false],
			['personal', true],
		]);
	});

	it('keeps personal when it is empty and leaves out other empty sections', () => {
		expect(buildPickerSections({personal: []}, {isGuild: true}).sections.map((s) => s.key)).toEqual(['personal']);
		expect(
			buildPickerSections(
				{pinned: [], community: COMMUNITY, favorites: [], personal: []},
				{isGuild: true},
			).sections.map((s) => s.key),
		).toEqual(['community', 'personal']);
	});

	it('keeps pinned and favorites in a DM', () => {
		const input = {pinned: [entry('n1')], community: COMMUNITY, favorites: [entry('f1')], personal: PERSONAL};
		expect(buildPickerSections(input, {isGuild: false}).sections.map((s) => s.key)).toEqual([
			'pinned',
			'favorites',
			'personal',
		]);
	});

	it('shows a community sound the user favorited under both sections', () => {
		const {sections} = buildPickerSections(
			{community: COMMUNITY, favorites: [COMMUNITY[0]], personal: []},
			{isGuild: true},
		);
		expect(sections.map((s) => s.key)).toEqual(['community', 'favorites', 'personal']);
		expect(ids(sections[1].sounds)).toEqual(['c1']);
	});
});

describe('buildPickerSections with personal disabled', () => {
	it('keeps community sounds and disables only the personal section', () => {
		const {sections} = buildPickerSections(
			{community: COMMUNITY, personal: PERSONAL},
			{isGuild: true, personalAllowed: false},
		);
		expect(sections.map((s) => s.key)).toEqual(['community', 'personal']);
		expect(ids(sections[0].sounds)).toEqual(['c1', 'c2']);
		expect(sections[0].disabled).toBeUndefined();
		expect(sections[1]).toEqual({key: 'personal', sounds: [], allowAdd: false, disabled: true});
	});
});

describe('normalizeSoundQuery and matchesSoundQuery', () => {
	it('ignores case and accents', () => {
		expect(normalizeSoundQuery('  Bôó ')).toBe('boo');
		expect(matchesSoundQuery(entry('1', {name: 'boo'}), 'Bôó')).toBe(true);
		expect(matchesSoundQuery(entry('1', {name: 'Café'}), 'cafe')).toBe(true);
		expect(matchesSoundQuery(entry('1', {name: 'zzz'}), 'boo')).toBe(false);
	});

	it('matches composed and decomposed accents against each other', () => {
		const composed = 'é';
		const decomposed = 'é';
		expect(matchesSoundQuery(entry('1', {name: `caf${composed}`}), `caf${decomposed}`)).toBe(true);
		expect(matchesSoundQuery(entry('1', {name: `caf${decomposed}`}), `caf${composed}`)).toBe(true);
	});

	it('matches a dotted capital I with a plain i whatever the device locale', () => {
		expect(matchesSoundQuery(entry('1', {name: 'İstanbul'}), 'istanbul')).toBe(true);
		expect(matchesSoundQuery(entry('1', {name: 'istanbul'}), 'İstanbul')).toBe(true);
	});

	it('matches the emoji, with and without the variation selector', () => {
		const heart = entry('1', {name: 'love', emoji: '❤️'});
		expect(matchesSoundQuery(heart, '❤')).toBe(true);
		expect(matchesSoundQuery(heart, '❤️')).toBe(true);
		expect(matchesSoundQuery(entry('2', {name: 'love', emoji: '❤'}), '❤️')).toBe(true);
		expect(matchesSoundQuery(entry('3', {name: 'love'}), '❤')).toBe(false);
	});

	it('matches everything for an empty or blank query', () => {
		expect(matchesSoundQuery(entry('1'), '')).toBe(true);
		expect(matchesSoundQuery(entry('1'), '   ')).toBe(true);
	});
});

describe('buildPickerSections with a query', () => {
	const input = {
		pinned: [entry('n1', {name: 'Boing'}), entry('n2', {name: 'Zap'})],
		community: [entry('c1', {name: 'boom'}), entry('c2', {name: 'Zip'}), entry('c3', {name: 'x', emoji: '💥'})],
		favorites: [entry('f1', {name: 'Bôa'})],
		personal: [entry('p1', {name: 'zzz'})],
	};

	it('filters every section and keeps only the ones with matches', () => {
		const {sections, noMatches} = buildPickerSections(input, {isGuild: true, query: 'bo'});
		expect(sections.map((s) => [s.key, ids(s.sounds)])).toEqual([
			['pinned', ['n1']],
			['community', ['c1']],
			['favorites', ['f1']],
		]);
		expect(noMatches).toBe(false);
	});

	it('filters on the emoji', () => {
		const {sections} = buildPickerSections(input, {isGuild: true, query: '💥'});
		expect(sections.map((s) => [s.key, ids(s.sounds)])).toEqual([['community', ['c3']]]);
	});

	it('reports no matches and hides the add tile', () => {
		const result = buildPickerSections(input, {isGuild: true, query: 'nope'});
		expect(result).toEqual({sections: [], noMatches: true});
		const personalOnly = buildPickerSections({personal: [entry('p1', {name: 'abc'})]}, {isGuild: true, query: 'ab'});
		expect(personalOnly.sections.map((s) => [s.key, s.allowAdd])).toEqual([['personal', false]]);
	});

	it('drops the disabled personal section while searching', () => {
		const result = buildPickerSections(input, {isGuild: true, query: 'nope', personalAllowed: false});
		expect(result).toEqual({sections: [], noMatches: true});
	});

	it('is not a search for a blank query', () => {
		const {sections, noMatches} = buildPickerSections(input, {isGuild: true, query: '  '});
		expect(sections.map((s) => s.key)).toEqual(['pinned', 'community', 'favorites', 'personal']);
		expect(sections[3].allowAdd).toBe(true);
		expect(noMatches).toBe(false);
	});
});

describe('sortPickerSounds', () => {
	const sounds = [entry('a'), entry('b'), entry('c'), entry('d'), entry('e')];

	it('puts recent plays first by last play, the rest in input order', () => {
		const recent = [
			{id: 'd', last_played_at: 300},
			{id: 'b', last_played_at: 500},
		];
		expect(ids(sortPickerSounds(sounds, 'recent', {recent}))).toEqual(['b', 'd', 'a', 'c', 'e']);
	});

	it('keeps input order for equal recent times', () => {
		const recent = [
			{id: 'c', last_played_at: 100},
			{id: 'a', last_played_at: 100},
		];
		expect(ids(sortPickerSounds(sounds, 'recent', {recent}))).toEqual(['a', 'c', 'b', 'd', 'e']);
	});

	it('orders trending by count, then last play, then input order', () => {
		const playCounts = [
			{id: 'e', count: 2, last_played_at: 100},
			{id: 'c', count: 5, last_played_at: 50},
			{id: 'a', count: 2, last_played_at: 200},
			{id: 'b', count: 2, last_played_at: 200},
		];
		expect(ids(sortPickerSounds(sounds, 'trending', {playCounts}))).toEqual(['c', 'a', 'b', 'e', 'd']);
	});

	it('ignores ranking data for the other mode and for sounds not in the list', () => {
		const recent = [{id: 'zzz', last_played_at: 1}];
		expect(ids(sortPickerSounds(sounds, 'trending', {recent}))).toEqual(['a', 'b', 'c', 'd', 'e']);
		expect(ids(sortPickerSounds(sounds, 'recent', {recent}))).toEqual(['a', 'b', 'c', 'd', 'e']);
	});

	it('does not change the input', () => {
		const copy = [...sounds];
		sortPickerSounds(sounds, 'recent', {recent: [{id: 'e', last_played_at: 1}]});
		expect(sounds).toEqual(copy);
	});
});

describe('buildPickerSections sorting', () => {
	const input = {
		pinned: [entry('n2'), entry('n1')],
		community: [entry('c1'), entry('c2'), entry('c3')],
		favorites: [entry('f1'), entry('f2')],
		personal: [entry('p1'), entry('p2')],
	};

	it('sorts every section but pinned in recent mode', () => {
		const recent = [
			{id: 'n1', last_played_at: 900},
			{id: 'c3', last_played_at: 800},
			{id: 'f2', last_played_at: 700},
			{id: 'p2', last_played_at: 600},
		];
		const {sections} = buildPickerSections(input, {isGuild: true, sort: 'recent', recent});
		expect(sections.map((s) => ids(s.sounds))).toEqual([
			['n2', 'n1'],
			['c3', 'c1', 'c2'],
			['f2', 'f1'],
			['p2', 'p1'],
		]);
	});

	it('sorts by play count in trending mode', () => {
		const playCounts = [
			{id: 'c2', count: 9, last_played_at: 1},
			{id: 'p2', count: 1, last_played_at: 1},
		];
		const {sections} = buildPickerSections(input, {isGuild: true, sort: 'trending', playCounts});
		expect(sections.map((s) => ids(s.sounds))).toEqual([
			['n2', 'n1'],
			['c2', 'c1', 'c3'],
			['f1', 'f2'],
			['p2', 'p1'],
		]);
	});
});

describe('mergeRecentPlays', () => {
	it('lets a later local play override an older server time', () => {
		const merged = mergeRecentPlays(
			[
				{id: 'a', last_played_at: 100},
				{id: 'b', last_played_at: 200},
			],
			new Map([
				['a', 300],
				['b', 150],
				['c', 50],
			]),
		);
		expect(Object.fromEntries(merged.map((p) => [p.id, p.last_played_at]))).toEqual({a: 300, b: 200, c: 50});
	});

	it('works without server data', () => {
		expect(mergeRecentPlays(undefined, new Map())).toEqual([]);
	});

	it('moves a sound played locally to the front', () => {
		const sounds = [entry('a'), entry('b'), entry('c')];
		const recent = mergeRecentPlays([{id: 'a', last_played_at: 100}], new Map([['c', 500]]));
		expect(ids(sortPickerSounds(sounds, 'recent', {recent}))).toEqual(['c', 'a', 'b']);
	});
});

describe('pickerPrefetchOrder', () => {
	it('puts pinned first and caps the rest at 16', () => {
		const community = Array.from({length: 20}, (_, i) => entry(`c${i}`));
		const order = pickerPrefetchOrder({pinned: [entry('n1')], community, personal: PERSONAL}, {isGuild: true});
		expect(ids(order)).toEqual(['n1', ...community.slice(0, 16).map((e) => e.id)]);
		expect(order).toHaveLength(17);
	});

	it('takes community, favorites and personal in that order after pinned', () => {
		const favorites = Array.from({length: 10}, (_, i) => entry(`f${i}`));
		const personal = Array.from({length: 10}, (_, i) => entry(`p${i}`));
		const order = pickerPrefetchOrder(
			{pinned: [entry('n1')], community: COMMUNITY, favorites, personal},
			{isGuild: true},
		);
		expect(ids(order)).toEqual([
			'n1',
			'c1',
			'c2',
			...favorites.map((e) => e.id),
			...personal.slice(0, 4).map((e) => e.id),
		]);
	});

	it('follows the sort before capping', () => {
		const community = Array.from({length: 20}, (_, i) => entry(`c${i}`));
		const order = pickerPrefetchOrder(
			{community, personal: []},
			{isGuild: true, sort: 'trending', playCounts: [{id: 'c19', count: 3, last_played_at: 1}]},
		);
		expect(order[0].id).toBe('c19');
		expect(order).toHaveLength(16);
	});

	it('skips community in a DM', () => {
		const order = pickerPrefetchOrder({community: COMMUNITY, personal: PERSONAL}, {isGuild: false});
		expect(ids(order)).toEqual(['p1', 'p2']);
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
		hasServerSounds: false,
		pickerFailed: false,
		personalAllowed: true,
		libraryLoaded: true,
		libraryFailed: false,
		personalCount: 0,
	};

	it('shows loaded server sounds while the personal library is still loading', () => {
		expect(pickerView({...base, hasServerSounds: true, libraryLoaded: false})).toEqual({
			view: 'ready',
			personal: 'loading',
		});
	});

	it('keeps loaded server sounds when the personal library fails with no sounds', () => {
		expect(pickerView({...base, hasServerSounds: true, libraryLoaded: false, libraryFailed: true})).toEqual({
			view: 'ready',
			personal: 'failed',
		});
	});

	it('ignores the personal library state when personal sounds are disabled', () => {
		expect(
			pickerView({...base, hasServerSounds: true, personalAllowed: false, libraryLoaded: false, libraryFailed: true}),
		).toEqual({view: 'ready', personal: 'ready'});
		expect(pickerView({...base, personalAllowed: false, libraryLoaded: false})).toEqual({
			view: 'ready',
			personal: 'ready',
		});
	});

	it('falls back to the full-picker states when there are no server sounds', () => {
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
