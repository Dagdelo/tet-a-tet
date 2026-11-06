// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardPickerSort} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {
	SoundboardPickerResponse,
	SoundboardSoundEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

export const PICKER_PERSONAL_PREFETCH_COUNT = 16;

// Same margin as SoundboardLibrary: a URL this close to expiry may die before the fetch starts.
const URL_REFRESH_MARGIN_MS = 30_000;

export type PickerSectionKey = 'pinned' | 'community' | 'favorites' | 'personal';

export interface PickerSectionsInput {
	pinned?: ReadonlyArray<SoundboardSoundEntry>;
	community?: ReadonlyArray<SoundboardSoundEntry>;
	favorites?: ReadonlyArray<SoundboardSoundEntry>;
	personal: ReadonlyArray<SoundboardSoundEntry>;
}

export interface PickerSection {
	key: PickerSectionKey;
	sounds: Array<SoundboardSoundEntry>;
	allowAdd: boolean;
	disabled?: boolean;
}

export interface PickerRecentPlay {
	id: string;
	last_played_at: number;
}

export interface PickerPlayCount {
	id: string;
	count: number;
	last_played_at: number;
}

export interface PickerRanking {
	recent?: ReadonlyArray<PickerRecentPlay>;
	playCounts?: ReadonlyArray<PickerPlayCount>;
}

// toLowerCase, not toLocaleLowerCase: the result must not depend on the device locale.
// Lowercasing before decomposition turns a dotted capital I into "i" plus a combining dot, which the mark strip removes.
// Stripping marks also drops the emoji variation selector, so a bare and a presentation-form emoji match each other.
export function normalizeSoundQuery(text: string): string {
	return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').trim();
}

export function matchesSoundQuery(entry: Pick<SoundboardSoundEntry, 'name' | 'emoji'>, query: string): boolean {
	const needle = normalizeSoundQuery(query);
	if (needle === '') return true;
	if (normalizeSoundQuery(entry.name).includes(needle)) return true;
	return entry.emoji ? normalizeSoundQuery(entry.emoji).includes(needle) : false;
}

// Server times plus the plays made since the picker opened: the later time wins per sound.
export function mergeRecentPlays(
	server: ReadonlyArray<PickerRecentPlay> | undefined,
	local: ReadonlyMap<string, number>,
): Array<PickerRecentPlay> {
	const merged = new Map<string, number>();
	for (const play of server ?? []) merged.set(play.id, play.last_played_at);
	for (const [id, at] of local) {
		const previous = merged.get(id);
		if (previous === undefined || previous < at) merged.set(id, at);
	}
	return [...merged].map(([id, last_played_at]) => ({id, last_played_at}));
}

// Stable: ranked sounds first, the rest keep their input order.
export function sortPickerSounds(
	sounds: ReadonlyArray<SoundboardSoundEntry>,
	mode: SoundboardPickerSort,
	ranking: PickerRanking,
): Array<SoundboardSoundEntry> {
	const ranked: Array<{sound: SoundboardSoundEntry; primary: number; secondary: number}> = [];
	const unranked: Array<SoundboardSoundEntry> = [];
	if (mode === 'recent') {
		const last = new Map<string, number>();
		for (const play of ranking.recent ?? []) last.set(play.id, play.last_played_at);
		for (const sound of sounds) {
			const at = last.get(sound.id);
			if (at === undefined) unranked.push(sound);
			else ranked.push({sound, primary: at, secondary: 0});
		}
	} else {
		const counts = new Map<string, PickerPlayCount>();
		for (const play of ranking.playCounts ?? []) counts.set(play.id, play);
		for (const sound of sounds) {
			const play = counts.get(sound.id);
			if (play === undefined) unranked.push(sound);
			else ranked.push({sound, primary: play.count, secondary: play.last_played_at});
		}
	}
	// Array.prototype.sort is stable, so equal ranks keep their input order.
	ranked.sort((a, b) => b.primary - a.primary || b.secondary - a.secondary);
	return [...ranked.map((item) => item.sound), ...unranked];
}

export function buildPickerSections(
	input: PickerSectionsInput,
	options: PickerRanking & {
		isGuild: boolean;
		personalAllowed?: boolean;
		query?: string;
		sort?: SoundboardPickerSort;
	},
): {sections: Array<PickerSection>; noMatches: boolean} {
	const query = normalizeSoundQuery(options.query ?? '');
	const searching = query !== '';
	const sortMode = options.sort ?? 'recent';
	const ranking = {recent: options.recent, playCounts: options.playCounts};
	const prepare = (sounds: ReadonlyArray<SoundboardSoundEntry> | undefined, sorted: boolean) => {
		const matching = (sounds ?? []).filter((sound) => !searching || matchesSoundQuery(sound, query));
		return sorted ? sortPickerSounds(matching, sortMode, ranking) : matching;
	};

	const sections: Array<PickerSection> = [];
	const pinned = prepare(input.pinned, false);
	if (pinned.length > 0) sections.push({key: 'pinned', sounds: pinned, allowAdd: false});
	const community = options.isGuild ? prepare(input.community, true) : [];
	if (community.length > 0) sections.push({key: 'community', sounds: community, allowAdd: false});
	const favorites = prepare(input.favorites, true);
	if (favorites.length > 0) sections.push({key: 'favorites', sounds: favorites, allowAdd: false});
	if (options.personalAllowed === false) {
		if (!searching) sections.push({key: 'personal', sounds: [], allowAdd: false, disabled: true});
	} else {
		const personal = prepare(input.personal, true);
		if (!searching || personal.length > 0) {
			sections.push({key: 'personal', sounds: personal, allowAdd: !searching});
		}
	}
	return {sections, noMatches: searching && sections.length === 0};
}

export function pickerPrefetchOrder(
	input: PickerSectionsInput,
	options: PickerRanking & {isGuild: boolean; sort?: SoundboardPickerSort},
): Array<SoundboardSoundEntry> {
	const sortMode = options.sort ?? 'recent';
	const ranking = {recent: options.recent, playCounts: options.playCounts};
	const community = options.isGuild ? sortPickerSounds(input.community ?? [], sortMode, ranking) : [];
	const favorites = sortPickerSounds(input.favorites ?? [], sortMode, ranking);
	const personal = sortPickerSounds(input.personal, sortMode, ranking);
	return [
		...(input.pinned ?? []),
		...[...community, ...favorites, ...personal].slice(0, PICKER_PERSONAL_PREFETCH_COUNT),
	];
}

export interface ChannelPickerResponse {
	channelId: string;
	response: SoundboardPickerResponse;
}

export function pickerResponseFor(
	stored: ChannelPickerResponse | null,
	channelId: string | null,
): SoundboardPickerResponse | null {
	return stored && stored.channelId === channelId ? stored.response : null;
}

export type PickerPersonalStatus = 'ready' | 'loading' | 'failed';

export interface PickerViewInput {
	hasServerSounds: boolean;
	pickerFailed: boolean;
	personalAllowed: boolean;
	libraryLoaded: boolean;
	libraryFailed: boolean;
	personalCount: number;
}

export function pickerView(input: PickerViewInput): {
	view: 'error' | 'loading' | 'ready';
	personal: PickerPersonalStatus;
} {
	let personal: PickerPersonalStatus = 'ready';
	if (input.personalAllowed) {
		if (input.libraryFailed && input.personalCount === 0) personal = 'failed';
		else if (!input.libraryLoaded) personal = 'loading';
	}
	if (input.hasServerSounds) return {view: 'ready', personal};
	if (input.pickerFailed && input.personalCount === 0) return {view: 'error', personal};
	if (personal === 'failed') return {view: 'error', personal};
	if (personal === 'loading') return {view: 'loading', personal};
	return {view: 'ready', personal};
}

export function pickerEntryUrl(entry: SoundboardSoundEntry, serverNowMs: number): string | null {
	if (!entry.url || entry.url_expires_at === undefined) return null;
	return entry.url_expires_at - serverNowMs > URL_REFRESH_MARGIN_MS ? entry.url : null;
}

export interface PickerFooterActions {
	report: true;
	suggest: boolean;
	mine: boolean;
}

export function pickerFooterActions(
	response: Pick<SoundboardPickerResponse, 'suggestions_allowed'> | null | undefined,
	isGuild: boolean,
): PickerFooterActions {
	return {
		report: true,
		suggest: isGuild && response?.suggestions_allowed === true,
		mine: isGuild && response?.suggestions_allowed !== undefined,
	};
}
