// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {act, createElement as h, type ReactNode} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const state = vi.hoisted(() => ({
	mobile: false,
	combos: [{key: '\\', ctrlOrMeta: true}] as Array<Record<string, unknown>>,
}));

vi.mock('@lingui/core/macro', () => ({msg: (d: unknown) => d}));
vi.mock('@lingui/react/macro', () => ({
	useLingui: () => ({i18n: {_: (d: {message: string}) => d.message}}),
}));
vi.mock('@app/features/input/state/InputKeybind', () => ({
	default: {getActiveCombosForAction: () => state.combos},
}));
vi.mock('@app/features/platform/utils/PlatformHelpers', () => ({isApplePlatform: () => false}));
vi.mock('@app/features/ui/state/MobileLayout', () => ({
	default: {
		get enabled() {
			return state.mobile;
		},
	},
}));
vi.mock('@app/features/ui/keybind_hint/KeybindHint', () => ({TooltipWithKeybind: () => null}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({Tooltip: ({children}: {children: ReactNode}) => children}));

const {DmListToggle} = await import('@app/features/tetatet/layout/DmListToggle');
const {default: SidebarCollapse, DM_LIST_REGION_ATTRIBUTE} = await import(
	'@app/features/tetatet/layout/SidebarCollapse'
);
const {observer} = await import('mobx-react-lite');

// Mirrors DirectMessageLayout: one persistent region whose content swaps with the collapsed state.
const Harness = observer(() =>
	h(
		'div',
		null,
		h('div', {[DM_LIST_REGION_ATTRIBUTE]: true}, [
			SidebarCollapse.collapsed
				? h('nav', {key: 'strip'}, h(DmListToggle, {expanded: false}))
				: h('aside', {key: 'list'}, [
						h('button', {key: 'row', id: 'row', type: 'button'}, 'row'),
						h(DmListToggle, {key: 'toggle', expanded: true}),
					]),
		]),
		h('textarea', {id: 'composer'}),
	),
);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
	(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
	state.mobile = false;
	state.combos = [{key: '\\', ctrlOrMeta: true}];
	SidebarCollapse.setCollapsed(false);
	container = document.createElement('div');
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
});

const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-expanded]');

describe('DmListToggle focus', () => {
	it('moves focus from the collapse button to the expand button and back', () => {
		act(() => root.render(h(Harness)));
		expect(toggle()?.getAttribute('aria-label')).toBe('Collapse conversations');
		act(() => toggle()?.focus());
		act(() => toggle()?.click());
		expect(toggle()?.getAttribute('aria-label')).toBe('Expand conversations');
		expect(document.activeElement).toBe(toggle());
		act(() => toggle()?.click());
		expect(toggle()?.getAttribute('aria-label')).toBe('Collapse conversations');
		expect(document.activeElement).toBe(toggle());
	});

	it('carries focus from a row when the shortcut folds the list', () => {
		act(() => root.render(h(Harness)));
		act(() => container.querySelector<HTMLButtonElement>('#row')?.focus());
		act(() => {
			SidebarCollapse.toggleFromShortcut({pathname: '/channels/@me/1', mobile: false});
		});
		expect(document.activeElement).toBe(toggle());
	});

	it('leaves focus in the composer when the shortcut toggles from there', () => {
		act(() => root.render(h(Harness)));
		const composer = container.querySelector<HTMLTextAreaElement>('#composer');
		act(() => composer?.focus());
		act(() => {
			SidebarCollapse.toggleFromShortcut({pathname: '/channels/@me/1', mobile: false});
		});
		expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
		expect(document.activeElement).toBe(composer);
		act(() => {
			SidebarCollapse.toggleFromShortcut({pathname: '/channels/@me/1', mobile: false});
		});
		expect(document.activeElement).toBe(composer);
	});

	it('hides the toggle on mobile', () => {
		state.mobile = true;
		act(() => root.render(h(Harness)));
		expect(toggle()).toBeNull();
	});

	it('announces the active binding, not a fixed one', () => {
		act(() => root.render(h(Harness)));
		expect(toggle()?.getAttribute('aria-keyshortcuts')).toBe('Control+\\');
		act(() => root.unmount());
		state.combos = [{key: 'b', alt: true}];
		root = createRoot(container);
		act(() => root.render(h(Harness)));
		expect(toggle()?.getAttribute('aria-keyshortcuts')).toBe('Alt+B');
	});
});
