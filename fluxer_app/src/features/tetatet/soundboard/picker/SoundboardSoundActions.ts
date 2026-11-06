// SPDX-License-Identifier: AGPL-3.0-or-later

import type {PickerSectionKey} from '@app/features/tetatet/soundboard/picker/SoundboardPickerSections';
import {SOUNDBOARD_MAX_PINS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry, SoundboardSoundRef} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

export type SoundMenuItem =
	| 'preview'
	| 'favorite'
	| 'unfavorite'
	| 'pin'
	| 'unpin'
	| 'move_left'
	| 'move_right'
	| 'mute'
	| 'unmute'
	| 'rename'
	| 'delete'
	| 'report';

export const PICKER_REFETCH_COALESCE_MS = 250;

export function soundMenuItems(input: {
	entry: SoundboardSoundEntry;
	section: PickerSectionKey;
	isFavorite: boolean;
	pinIndex: number | null;
	pinCount: number;
	pinsKnown: boolean;
	isMuted: boolean;
	currentUserId: string;
}): Array<SoundMenuItem> {
	const items: Array<SoundMenuItem> = ['preview'];
	if (input.entry.owner_kind === 'guild') items.push(input.isFavorite ? 'unfavorite' : 'favorite');
	if (!input.pinsKnown) {
		// No pin actions until the scope's pins load: a write now would replace the stored ones.
	} else if (input.pinIndex === null) {
		if (input.pinCount < SOUNDBOARD_MAX_PINS) items.push('pin');
	} else {
		items.push('unpin');
		if (input.section === 'pinned') {
			if (input.pinIndex > 0) items.push('move_left');
			if (input.pinIndex < input.pinCount - 1) items.push('move_right');
		}
	}
	items.push(input.isMuted ? 'unmute' : 'mute');
	if (
		input.section === 'personal' &&
		input.entry.owner_kind === 'user' &&
		input.entry.owner_id === input.currentUserId
	) {
		items.push('rename', 'delete');
	}
	if (input.entry.creator_id !== input.currentUserId) items.push('report');
	return items;
}

// A pinned tile keeps the kind it was pinned with, so the pinned section has none to offer.
export function pinKindForSection(section: PickerSectionKey): SoundboardSoundRef['kind'] | null {
	switch (section) {
		case 'personal':
			return 'personal';
		case 'favorites':
			return 'favorite';
		case 'community':
			return 'community';
		case 'pinned':
			return null;
	}
}

// Pin slots keep gaps after an unpin, so order and boundaries come from the occupied slots only.
export function occupiedPinSlots(pins: ReadonlyArray<unknown>): Array<number> {
	const occupied: Array<number> = [];
	pins.forEach((slot, index) => {
		if (slot !== null && slot !== undefined) occupied.push(index);
	});
	return occupied;
}

export function pinMoveDelta(pins: ReadonlyArray<unknown>, slotIndex: number, direction: -1 | 1): number | null {
	const occupied = occupiedPinSlots(pins);
	const position = occupied.indexOf(slotIndex);
	if (position < 0) return null;
	const neighbour = occupied[position + direction];
	return neighbour === undefined ? null : neighbour - slotIndex;
}

export interface LatestRequestGate {
	begin: () => number;
	isCurrent: (token: number) => boolean;
	// True when a request that started later already applied its response.
	isSuperseded: (token: number) => boolean;
	// Claims the right to apply; false when a later-started request already applied.
	accept: (token: number) => boolean;
}

export function createLatestRequestGate(): LatestRequestGate {
	let generation = 0;
	let applied = 0;
	return {
		begin: () => ++generation,
		isCurrent: (token) => token === generation,
		isSuperseded: (token) => token < applied,
		accept: (token) => {
			if (token < applied) return false;
			applied = token;
			return true;
		},
	};
}

// A response applies unless a request that started after it already applied; the initial load and refetches share one gate.
export async function fetchLatest<T>(
	gate: LatestRequestGate,
	fetch: () => Promise<T>,
	apply: (value: T) => void,
): Promise<T> {
	const token = gate.begin();
	const value = await fetch();
	if (gate.accept(token)) apply(value);
	return value;
}

interface EscapeClearOptions {
	getQuery: () => string;
	contains: (target: EventTarget | null) => boolean;
	clear: () => void;
}

// The layer manager closes a popout on Escape during document capture. A listener on the window runs earlier, so a
// non-empty search clears first and the popout stays open.
export function attachSearchEscapeClear(target: EventTarget, options: EscapeClearOptions): () => void {
	const listener = (event: Event): void => {
		if ((event as KeyboardEvent).key !== 'Escape') return;
		if (options.getQuery() === '' || !options.contains(event.target)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		options.clear();
	};
	target.addEventListener('keydown', listener, {capture: true});
	return () => target.removeEventListener('keydown', listener, {capture: true});
}

export function shouldRefetchOnRevision(previous: number, next: number, open: boolean): boolean {
	return open && next !== previous;
}

export function createCoalescedTrigger(
	run: () => void,
	delayMs: number = PICKER_REFETCH_COALESCE_MS,
): {trigger: () => void; cancel: () => void} {
	let timer: ReturnType<typeof setTimeout> | null = null;
	return {
		trigger: () => {
			if (timer !== null) return;
			timer = setTimeout(() => {
				timer = null;
				run();
			}, delayMs);
		},
		cancel: () => {
			if (timer !== null) clearTimeout(timer);
			timer = null;
		},
	};
}
