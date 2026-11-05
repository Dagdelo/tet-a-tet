// SPDX-License-Identifier: AGPL-3.0-or-later

import type {
	SoundboardPickerResponse,
	SoundboardSoundEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

export const PICKER_PERSONAL_PREFETCH_COUNT = 16;

// Same margin as SoundboardLibrary: a URL this close to expiry may die before the fetch starts.
const URL_REFRESH_MARGIN_MS = 30_000;

export type PickerSectionKey = 'pinned' | 'trending' | 'defaults' | 'favorites' | 'personal';

export interface PickerSectionsInput {
	pinned?: ReadonlyArray<SoundboardSoundEntry>;
	trending?: ReadonlyArray<SoundboardSoundEntry>;
	defaults?: ReadonlyArray<SoundboardSoundEntry>;
	favorites?: ReadonlyArray<SoundboardSoundEntry>;
	personal: ReadonlyArray<SoundboardSoundEntry>;
}

export interface PickerSection {
	key: PickerSectionKey;
	sounds: Array<SoundboardSoundEntry>;
	allowAdd: boolean;
	disabled?: boolean;
}

function defaultsFor(input: PickerSectionsInput, isGuild: boolean): Array<SoundboardSoundEntry> {
	return isGuild ? [...(input.defaults ?? [])] : [];
}

export function buildPickerSections(
	input: PickerSectionsInput,
	options: {isGuild: boolean; personalAllowed?: boolean},
): Array<PickerSection> {
	const sections: Array<PickerSection> = [];
	const pinned = input.pinned ?? [];
	if (pinned.length > 0) sections.push({key: 'pinned', sounds: [...pinned], allowAdd: false});
	const trending = input.trending ?? [];
	if (trending.length > 0) sections.push({key: 'trending', sounds: [...trending], allowAdd: false});
	const defaults = defaultsFor(input, options.isGuild);
	if (defaults.length > 0) sections.push({key: 'defaults', sounds: defaults, allowAdd: false});
	const favorites = input.favorites ?? [];
	if (favorites.length > 0) sections.push({key: 'favorites', sounds: [...favorites], allowAdd: false});
	if (options.personalAllowed === false) {
		sections.push({key: 'personal', sounds: [], allowAdd: false, disabled: true});
	} else {
		sections.push({key: 'personal', sounds: [...input.personal], allowAdd: true});
	}
	return sections;
}

export function pickerPrefetchOrder(
	input: PickerSectionsInput,
	options: {isGuild: boolean},
): Array<SoundboardSoundEntry> {
	return [
		...(input.pinned ?? []),
		...defaultsFor(input, options.isGuild),
		...(input.trending ?? []),
		...[...(input.favorites ?? []), ...input.personal].slice(0, PICKER_PERSONAL_PREFETCH_COUNT),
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
	hasDefaults: boolean;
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
	if (input.hasDefaults) return {view: 'ready', personal};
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
