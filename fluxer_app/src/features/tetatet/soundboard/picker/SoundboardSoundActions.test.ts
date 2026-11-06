// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	attachSearchEscapeClear,
	createCoalescedTrigger,
	createLatestRequestGate,
	fetchLatest,
	occupiedPinSlots,
	pinKindForSection,
	pinMoveDelta,
	shouldRefetchOnRevision,
	soundMenuItems,
} from '@app/features/tetatet/soundboard/picker/SoundboardSoundActions';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

function entry(overrides: Partial<SoundboardSoundEntry> = {}): SoundboardSoundEntry {
	return {
		id: '1',
		name: 'x',
		owner_kind: 'guild',
		owner_id: '900',
		creator_id: '901',
		...overrides,
	} as SoundboardSoundEntry;
}

const base = {
	entry: entry(),
	section: 'favorites' as const,
	isFavorite: false,
	pinIndex: null as number | null,
	pinCount: 0,
	pinsKnown: true,
	isMuted: false,
	currentUserId: '200',
};

describe('soundMenuItems', () => {
	it('gives a personal tile rename, delete and pin but no favorite', () => {
		const items = soundMenuItems({
			...base,
			entry: entry({owner_kind: 'user', owner_id: '200', creator_id: '200'}),
			section: 'personal',
		});
		expect(items).toEqual(['preview', 'pin', 'mute', 'rename', 'delete']);
	});

	it("puts report last for another user's community or personal tile in every section", () => {
		const sections = ['pinned', 'community', 'favorites', 'personal'] as const;
		const others = [entry(), entry({owner_kind: 'user', owner_id: '201', creator_id: '201'})];
		for (const other of others) {
			for (const section of sections) {
				const items = soundMenuItems({...base, entry: other, section});
				expect(items[items.length - 1]).toBe('report');
			}
		}
	});

	it("gives no report for the viewer's own sounds", () => {
		const own = entry({owner_kind: 'user', owner_id: '200', creator_id: '200'});
		for (const section of ['pinned', 'favorites', 'personal'] as const) {
			expect(soundMenuItems({...base, entry: own, section})).not.toContain('report');
		}
	});

	it('gives no rename or delete for a personal sound outside the personal section or of another user', () => {
		const own = entry({owner_kind: 'user', owner_id: '200'});
		expect(soundMenuItems({...base, entry: own, section: 'pinned', pinIndex: 0, pinCount: 1})).not.toContain('rename');
		const other = entry({owner_kind: 'user', owner_id: '201'});
		expect(soundMenuItems({...base, entry: other, section: 'personal'})).not.toContain('delete');
	});

	it('gives a community tile favorite or unfavorite by isFavorite', () => {
		expect(soundMenuItems({...base, isFavorite: false})).toContain('favorite');
		expect(soundMenuItems({...base, isFavorite: false})).not.toContain('unfavorite');
		expect(soundMenuItems({...base, isFavorite: true})).toContain('unfavorite');
		expect(soundMenuItems({...base, isFavorite: true})).not.toContain('favorite');
	});

	it('drops pin at 10 pins and shows unpin for a pinned sound', () => {
		expect(soundMenuItems({...base, pinCount: 9})).toContain('pin');
		expect(soundMenuItems({...base, pinCount: 10})).not.toContain('pin');
		const pinned = soundMenuItems({...base, section: 'pinned', pinIndex: 1, pinCount: 10});
		expect(pinned).toContain('unpin');
		expect(pinned).not.toContain('pin');
	});

	it('offers no pin, unpin or move until the scope pins are known', () => {
		const pinActions = ['pin', 'unpin', 'move_left', 'move_right'];
		const unknown = soundMenuItems({...base, section: 'personal', pinsKnown: false});
		const pinned = soundMenuItems({...base, section: 'pinned', pinIndex: 1, pinCount: 3, pinsKnown: false});
		for (const items of [unknown, pinned]) {
			for (const action of pinActions) expect(items).not.toContain(action);
			expect(items).toContain('preview');
		}
	});

	it('gives move items only in pinned and not at the ends', () => {
		const at = (section: 'pinned' | 'favorites', pinIndex: number) =>
			soundMenuItems({...base, section, pinIndex, pinCount: 3});
		expect(at('pinned', 1)).toEqual(expect.arrayContaining(['move_left', 'move_right']));
		expect(at('pinned', 0)).not.toContain('move_left');
		expect(at('pinned', 0)).toContain('move_right');
		expect(at('pinned', 2)).not.toContain('move_right');
		expect(at('pinned', 2)).toContain('move_left');
		expect(at('favorites', 1)).not.toContain('move_left');
		expect(at('favorites', 1)).not.toContain('move_right');
	});

	it('gives mute or unmute by isMuted', () => {
		expect(soundMenuItems({...base, isMuted: false})).toContain('mute');
		expect(soundMenuItems({...base, isMuted: true})).toContain('unmute');
		expect(soundMenuItems({...base, isMuted: true})).not.toContain('mute');
	});
});

describe('pinKindForSection', () => {
	it('maps each section to its pin kind', () => {
		expect(pinKindForSection('personal')).toBe('personal');
		expect(pinKindForSection('favorites')).toBe('favorite');
		expect(pinKindForSection('community')).toBe('community');
		expect(pinKindForSection('pinned')).toBeNull();
	});
});

describe('pin slots with gaps', () => {
	const slots = ['A', null, 'C'];

	it('lists only occupied slots', () => {
		expect(occupiedPinSlots(slots)).toEqual([0, 2]);
	});

	it('moves across a gap to the adjacent occupied slot', () => {
		expect(pinMoveDelta(slots, 0, 1)).toBe(2);
		expect(pinMoveDelta(slots, 2, -1)).toBe(-2);
	});

	it('returns null at the ends and for an empty slot', () => {
		expect(pinMoveDelta(slots, 0, -1)).toBeNull();
		expect(pinMoveDelta(slots, 2, 1)).toBeNull();
		expect(pinMoveDelta(slots, 1, 1)).toBeNull();
	});
});

describe('fetchLatest', () => {
	function deferred<T>() {
		let resolve!: (value: T) => void;
		const promise = new Promise<T>((r) => {
			resolve = r;
		});
		return {promise, resolve};
	}

	it('drops an older response that resolves after a newer one', async () => {
		const gate = createLatestRequestGate();
		const first = deferred<string>();
		const second = deferred<string>();
		const applied: Array<string> = [];
		const a = fetchLatest(
			gate,
			() => first.promise,
			(v) => applied.push(v),
		);
		const b = fetchLatest(
			gate,
			() => second.promise,
			(v) => applied.push(v),
		);
		second.resolve('new');
		await b;
		first.resolve('old');
		expect(await a).toBe('old');
		expect(applied).toEqual(['new']);
	});

	it('applies a lone request', async () => {
		const gate = createLatestRequestGate();
		const applied: Array<string> = [];
		await fetchLatest(
			gate,
			async () => 'x',
			(v) => applied.push(v),
		);
		expect(applied).toEqual(['x']);
	});
});

describe('initial load and refetch share one gate', () => {
	it('drops an older initial response that lands after a newer refetch applied', () => {
		const gate = createLatestRequestGate();
		const initial = gate.begin();
		const refetch = gate.begin();
		expect(gate.accept(refetch)).toBe(true);
		expect(gate.isSuperseded(initial)).toBe(true);
		expect(gate.accept(initial)).toBe(false);
	});

	it('applies the initial response while a newer refetch is still in flight', () => {
		const gate = createLatestRequestGate();
		const initial = gate.begin();
		gate.begin();
		expect(gate.isSuperseded(initial)).toBe(false);
		expect(gate.accept(initial)).toBe(true);
	});

	it('applies a newer refetch after an older initial response', () => {
		const gate = createLatestRequestGate();
		const initial = gate.begin();
		const refetch = gate.begin();
		expect(gate.accept(initial)).toBe(true);
		expect(gate.accept(refetch)).toBe(true);
	});
});

describe('attachSearchEscapeClear', () => {
	// Mirrors the browser order: window capture runs before the document capture listener of the layer manager.
	function setup(initialQuery: string, inside = true) {
		const win = new EventTarget();
		const doc = new EventTarget();
		let query = initialQuery;
		const popoutClosed = vi.fn();
		doc.addEventListener('keydown', () => popoutClosed(), {capture: true});
		attachSearchEscapeClear(win, {
			getQuery: () => query,
			contains: () => inside,
			clear: () => {
				query = '';
			},
		});
		const press = (key: string) => {
			const event = new Event('keydown', {cancelable: true}) as Event & {key: string};
			event.key = key;
			win.dispatchEvent(event);
			if (!event.cancelBubble) doc.dispatchEvent(event);
		};
		return {press, popoutClosed, getQuery: () => query};
	}

	it('clears a non-empty search first and keeps the popout open', () => {
		const {press, popoutClosed, getQuery} = setup('boom');
		press('Escape');
		expect(getQuery()).toBe('');
		expect(popoutClosed).not.toHaveBeenCalled();
		press('Escape');
		expect(popoutClosed).toHaveBeenCalledTimes(1);
	});

	it('leaves Escape to the layer manager when the search is empty or focus is outside', () => {
		const empty = setup('');
		empty.press('Escape');
		expect(empty.popoutClosed).toHaveBeenCalledTimes(1);
		const outside = setup('boom', false);
		outside.press('Escape');
		expect(outside.getQuery()).toBe('boom');
		expect(outside.popoutClosed).toHaveBeenCalledTimes(1);
	});

	it('ignores other keys', () => {
		const {press, getQuery} = setup('boom');
		press('a');
		expect(getQuery()).toBe('boom');
	});
});

describe('shouldRefetchOnRevision', () => {
	it('is true only when open and the revision changed', () => {
		expect(shouldRefetchOnRevision(3, 4, true)).toBe(true);
		expect(shouldRefetchOnRevision(3, 3, true)).toBe(false);
		expect(shouldRefetchOnRevision(3, 4, false)).toBe(false);
	});
});

describe('createCoalescedTrigger', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('runs once for several triggers within 250 ms', () => {
		const run = vi.fn();
		const {trigger} = createCoalescedTrigger(run);
		trigger();
		vi.advanceTimersByTime(100);
		trigger();
		vi.advanceTimersByTime(100);
		trigger();
		expect(run).not.toHaveBeenCalled();
		vi.advanceTimersByTime(50);
		expect(run).toHaveBeenCalledTimes(1);
		trigger();
		vi.advanceTimersByTime(250);
		expect(run).toHaveBeenCalledTimes(2);
	});

	it('does not run after cancel', () => {
		const run = vi.fn();
		const {trigger, cancel} = createCoalescedTrigger(run);
		trigger();
		cancel();
		vi.advanceTimersByTime(1000);
		expect(run).not.toHaveBeenCalled();
	});
});
