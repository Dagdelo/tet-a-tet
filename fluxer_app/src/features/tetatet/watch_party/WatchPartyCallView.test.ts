// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	CallViewOpeners,
	focusesPanel,
	HIDDEN_PAUSE_GRACE_MS,
	PANEL_FOCUS_WINDOW_MS,
	PanelFocusRequest,
	PanelStack,
	PlayerVisibility,
	resolveCallViewAction,
	resolveCompactPromptState,
	resolveSheetStartVisible,
} from '@app/features/tetatet/watch_party/WatchPartyCallView';
import {describe, expect, it, vi} from 'vitest';

describe('resolveCallViewAction', () => {
	it('scrolls when the panel is on screen', () => {
		expect(resolveCallViewAction({panelMounted: true, callViewMounted: true, canOpen: true})).toBe('scroll');
	});

	it('waits when the call view is open but the panel has not mounted yet', () => {
		expect(resolveCallViewAction({panelMounted: false, callViewMounted: true, canOpen: true})).toBe('wait');
	});

	it('opens the call view from the compact view', () => {
		expect(resolveCallViewAction({panelMounted: false, callViewMounted: false, canOpen: true})).toBe('open');
	});

	it('does nothing without a way to open the call view', () => {
		expect(resolveCallViewAction({panelMounted: false, callViewMounted: false, canOpen: false})).toBe('none');
	});
});

describe('focusesPanel', () => {
	it('focuses the panel when it is about to mount', () => {
		expect(focusesPanel('wait')).toBe(true);
		expect(focusesPanel('open')).toBe(true);
	});

	it('leaves focus alone when the panel is already there or cannot be shown', () => {
		expect(focusesPanel('scroll')).toBe(false);
		expect(focusesPanel('none')).toBe(false);
	});
});

describe('resolveCompactPromptState', () => {
	const base = {
		available: true,
		hasSession: true,
		sessionChannelId: 'c1',
		channelId: 'c1',
		panelMounted: false,
		canOpen: true,
	};

	it('offers to open the call view while a session runs', () => {
		expect(resolveCompactPromptState(base)).toBe('open');
	});

	it('falls back to a hint when the compact view cannot open the call view', () => {
		expect(resolveCompactPromptState({...base, canOpen: false})).toBe('hint');
	});

	it('hides without a session, when unavailable or when the panel is mounted', () => {
		expect(resolveCompactPromptState({...base, hasSession: false})).toBe('hidden');
		expect(resolveCompactPromptState({...base, available: false})).toBe('hidden');
		expect(resolveCompactPromptState({...base, panelMounted: true})).toBe('hidden');
	});

	it('hides in the compact view of another channel', () => {
		expect(resolveCompactPromptState({...base, channelId: 'c2'})).toBe('hidden');
		expect(resolveCompactPromptState({...base, sessionChannelId: null})).toBe('hidden');
	});
});

describe('resolveSheetStartVisible', () => {
	const base = {available: true, hasSession: false, connectedChannelId: 'c1', channelId: 'c1'};

	it('offers the start in the sheet of the call this device is in', () => {
		expect(resolveSheetStartVisible(base)).toBe(true);
	});

	it('hides while a session runs, when unavailable or for another call', () => {
		expect(resolveSheetStartVisible({...base, hasSession: true})).toBe(false);
		expect(resolveSheetStartVisible({...base, available: false})).toBe(false);
		expect(resolveSheetStartVisible({...base, channelId: 'c2'})).toBe(false);
		expect(resolveSheetStartVisible({...base, connectedChannelId: null})).toBe(false);
	});
});

describe('CallViewOpeners', () => {
	it('returns the latest opener for the channel and forgets disposed ones', () => {
		const openers = new CallViewOpeners();
		const first = vi.fn();
		const second = vi.fn();
		const other = vi.fn();
		const disposeFirst = openers.register('c1', first);
		const disposeSecond = openers.register('c1', second);
		openers.register('c2', other);
		expect(openers.get('c1')).toBe(second);
		expect(openers.get('c2')).toBe(other);
		disposeSecond();
		expect(openers.get('c1')).toBe(first);
		disposeFirst();
		expect(openers.get('c1')).toBeNull();
		expect(openers.get(null)).toBeNull();
	});

	it('keeps a later registration when an earlier one is disposed twice', () => {
		const openers = new CallViewOpeners();
		const dispose = openers.register('c1', vi.fn());
		const later = vi.fn();
		openers.register('c1', later);
		dispose();
		dispose();
		expect(openers.get('c1')).toBe(later);
	});
});

describe('PanelFocusRequest', () => {
	it('grants focus once within the window', () => {
		const focus = new PanelFocusRequest();
		focus.request(1000);
		expect(focus.take(1000 + PANEL_FOCUS_WINDOW_MS)).toBe(true);
		expect(focus.take(1000 + PANEL_FOCUS_WINDOW_MS)).toBe(false);
	});

	it('expires a stale request', () => {
		const focus = new PanelFocusRequest();
		focus.request(1000);
		expect(focus.take(1001 + PANEL_FOCUS_WINDOW_MS)).toBe(false);
	});

	it('never grants focus without a request', () => {
		expect(new PanelFocusRequest().take(0)).toBe(false);
	});
});

describe('PanelStack', () => {
	it('gives the player to the newest panel, before any player exists', () => {
		const stack = new PanelStack();
		expect(stack.owner).toBeNull();
		const call = stack.push();
		expect(stack.owner).toBe(call);
		const sheet = stack.push();
		expect(stack.owner).toBe(sheet);
		expect(stack.size).toBe(2);
	});

	it('moves the player with "Watch here" and hands it back on unmount', () => {
		const stack = new PanelStack();
		const call = stack.push();
		const sheet = stack.push();
		expect(stack.claim(call)).toBe(true);
		expect(stack.owner).toBe(call);
		expect(stack.claim(call)).toBe(false);
		stack.remove(call);
		expect(stack.owner).toBe(sheet);
		stack.remove(sheet);
		expect(stack.owner).toBeNull();
		expect(stack.claim(sheet)).toBe(false);
	});
});

describe('PlayerVisibility', () => {
	it('allows scripted starts only while at least half visible', () => {
		const visibility = new PlayerVisibility();
		expect(visibility.canStart).toBe(true);
		visibility.update(0.49, 0);
		expect(visibility.canStart).toBe(false);
		visibility.update(0.5, 10);
		expect(visibility.canStart).toBe(true);
	});

	it('pauses after 2 s under half visible, and a quick scroll resets the grace', () => {
		const visibility = new PlayerVisibility();
		visibility.update(0.2, 0);
		expect(visibility.isHidden(HIDDEN_PAUSE_GRACE_MS - 1)).toBe(false);
		visibility.update(0.1, 1500);
		expect(visibility.isHidden(HIDDEN_PAUSE_GRACE_MS)).toBe(true);
		visibility.update(0.9, 2500);
		expect(visibility.isHidden(2500)).toBe(false);
		visibility.update(0.3, 3000);
		expect(visibility.isHidden(4999)).toBe(false);
		visibility.reset();
		expect(visibility.canStart).toBe(true);
	});
});
