// SPDX-License-Identifier: AGPL-3.0-or-later

import SidebarCollapse, {isDmListToggleAvailable, isDmStripShown} from '@app/features/tetatet/layout/SidebarCollapse';
import {afterEach, describe, expect, it} from 'vitest';

describe('SidebarCollapse', () => {
	afterEach(() => SidebarCollapse.setCollapsed(false));

	it('starts expanded and toggles both ways', () => {
		expect(SidebarCollapse.collapsed).toBe(false);
		SidebarCollapse.toggle();
		expect(SidebarCollapse.collapsed).toBe(true);
		SidebarCollapse.toggle();
		expect(SidebarCollapse.collapsed).toBe(false);
	});

	it('keeps the choice while the app runs', () => {
		SidebarCollapse.setCollapsed(true);
		SidebarCollapse.setCollapsed(true);
		expect(SidebarCollapse.collapsed).toBe(true);
	});
});

describe('route predicate', () => {
	const desktop = (pathname: string) => ({pathname, mobile: false});

	it('is available on desktop DM routes only', () => {
		expect(isDmListToggleAvailable(desktop('/channels/@me'))).toBe(true);
		expect(isDmListToggleAvailable(desktop('/channels/@me/123'))).toBe(true);
		expect(isDmListToggleAvailable(desktop('/bookmarks'))).toBe(false);
		expect(isDmListToggleAvailable(desktop('/mentions'))).toBe(false);
		expect(isDmListToggleAvailable(desktop('/channels/111/222'))).toBe(false);
		expect(isDmListToggleAvailable({pathname: '/channels/@me/123', mobile: true})).toBe(false);
	});

	it('shows the strip only while collapsed and available', () => {
		const query = (collapsed: boolean, pathname: string, mobile = false) => ({collapsed, pathname, mobile});
		expect(isDmStripShown(query(true, '/channels/@me/123'))).toBe(true);
		expect(isDmStripShown(query(false, '/channels/@me/123'))).toBe(false);
		expect(isDmStripShown(query(true, '/bookmarks'))).toBe(false);
		expect(isDmStripShown(query(true, '/mentions'))).toBe(false);
		expect(isDmStripShown(query(true, '/channels/111/222'))).toBe(false);
		expect(isDmStripShown(query(true, '/channels/@me/123', true))).toBe(false);
	});

	it('follows the collapsed state across route changes', () => {
		SidebarCollapse.setCollapsed(true);
		const shown = (pathname: string) => isDmStripShown({collapsed: SidebarCollapse.collapsed, pathname, mobile: false});
		const path = ['/channels/@me/1', '/bookmarks', '/channels/@me/2', '/mentions', '/channels/9/8', '/channels/@me'];
		expect(path.map(shown)).toEqual([true, false, true, false, false, true]);
		SidebarCollapse.setCollapsed(false);
	});
});

describe('toggleFromShortcut', () => {
	afterEach(() => SidebarCollapse.setCollapsed(false));

	it('toggles on desktop DM routes', () => {
		expect(SidebarCollapse.toggleFromShortcut({pathname: '/channels/@me/1', mobile: false})).toBe(true);
		expect(SidebarCollapse.collapsed).toBe(true);
	});

	it.each([
		['/bookmarks', false],
		['/mentions', false],
		['/channels/1/2', false],
		['/channels/@me/1', true],
	])('does nothing on %s (mobile: %s)', (pathname, mobile) => {
		expect(SidebarCollapse.toggleFromShortcut({pathname, mobile})).toBe(false);
		expect(SidebarCollapse.collapsed).toBe(false);
	});
});
