// SPDX-License-Identifier: AGPL-3.0-or-later

import {makeAutoObservable} from 'mobx';

export const COLLAPSED_SIDEBAR_WIDTH = '3rem';
export const DM_LIST_REGION_ATTRIBUTE = 'data-dm-list-region';

interface RouteQuery {
	pathname: string;
	mobile: boolean;
}

interface StripQuery extends RouteQuery {
	collapsed: boolean;
}

/**
 * The one predicate for the strip: desktop DM routes only. /bookmarks and /mentions render the DM layout but
 * keep the full list, guild channel lists keep their width, and mobile never folds.
 */
export function isDmListToggleAvailable({pathname, mobile}: RouteQuery): boolean {
	return !mobile && pathname.startsWith('/channels/@me');
}

/** Rendering, sizing and the user area all read this. */
export function isDmStripShown({collapsed, pathname, mobile}: StripQuery): boolean {
	return collapsed && isDmListToggleAvailable({pathname, mobile});
}

/**
 * Whether the DM list is folded to the 3 rem strip. Kept for the app run only, so a restart opens the full list.
 * The strip never hides the list completely: the guild rail and the user area stay.
 */
class SidebarCollapse {
	collapsed = false;
	private restoreFocusOnMount = false;

	constructor() {
		makeAutoObservable<SidebarCollapse, 'restoreFocusOnMount'>(this, {restoreFocusOnMount: false}, {autoBind: true});
	}

	/** Folds or unfolds the list. Focus that sits inside the list region follows to the replacement toggle. */
	toggle(): void {
		const active = typeof document === 'undefined' ? null : document.activeElement;
		const region = typeof document === 'undefined' ? null : document.querySelector(`[${DM_LIST_REGION_ATTRIBUTE}]`);
		this.restoreFocusOnMount = Boolean(active && region?.contains(active));
		this.collapsed = !this.collapsed;
	}

	/** The shortcut: does nothing off the desktop DM routes. Returns whether it toggled. */
	toggleFromShortcut(query: RouteQuery): boolean {
		if (!isDmListToggleAvailable(query)) return false;
		this.toggle();
		return true;
	}

	setCollapsed(collapsed: boolean): void {
		this.collapsed = collapsed;
	}

	/** A toggle calls this when it mounts. True once per focus-carrying toggle. */
	consumeFocusRestore(): boolean {
		const restore = this.restoreFocusOnMount;
		this.restoreFocusOnMount = false;
		return restore;
	}
}

export default new SidebarCollapse();
