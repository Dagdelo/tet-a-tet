// SPDX-License-Identifier: AGPL-3.0-or-later

// How the watch party reaches the full call view from the compact one. The
// compact view hands over its own "open the full view" callback, the same one
// its corner fullscreen button calls.

export type CallViewAction = 'scroll' | 'wait' | 'open' | 'none';

export function resolveCallViewAction(input: {
	panelMounted: boolean;
	callViewMounted: boolean;
	canOpen: boolean;
}): CallViewAction {
	if (input.panelMounted) return 'scroll';
	if (input.callViewMounted) return 'wait';
	if (input.canOpen) return 'open';
	return 'none';
}

// The panel takes focus when it is about to mount: after the switch to the call view, or
// when the call view is already there. The control that started the session may be gone by
// then (the sheet's start button unmounts), so focus would otherwise fall to the page.
export function focusesPanel(action: CallViewAction): boolean {
	return action === 'wait' || action === 'open';
}

export type CompactPromptState = 'hidden' | 'open' | 'hint';

export function resolveCompactPromptState(input: {
	available: boolean;
	hasSession: boolean;
	sessionChannelId: string | null;
	channelId: string;
	panelMounted: boolean;
	canOpen: boolean;
}): CompactPromptState {
	if (!input.available || !input.hasSession || input.panelMounted) return 'hidden';
	if (input.sessionChannelId !== input.channelId) return 'hidden';
	return input.canOpen ? 'open' : 'hint';
}

// The mobile DM call sheet's compact preview has no height, so the control bar with the
// "Watch together" button is hidden there. The panel in the sheet offers the start itself.
export function resolveSheetStartVisible(input: {
	available: boolean;
	hasSession: boolean;
	connectedChannelId: string | null;
	channelId: string;
}): boolean {
	return input.available && !input.hasSession && input.connectedChannelId === input.channelId;
}

interface Entry {
	channelId: string;
	open: () => void;
}

export class CallViewOpeners {
	private entries: Array<Entry> = [];

	register(channelId: string, open: () => void): () => void {
		const entry: Entry = {channelId, open};
		this.entries.push(entry);
		return () => {
			this.entries = this.entries.filter((candidate) => candidate !== entry);
		};
	}

	get(channelId: string | null): (() => void) | null {
		if (channelId === null) return null;
		for (let index = this.entries.length - 1; index >= 0; index -= 1) {
			const entry = this.entries[index];
			if (entry.channelId === channelId) return entry.open;
		}
		return null;
	}
}

export const PANEL_FOCUS_WINDOW_MS = 5000;

// Focus moves to the panel only if it mounts soon after the switch we asked for.
export class PanelFocusRequest {
	private requestedAt: number | null = null;

	request(now: number): void {
		this.requestedAt = now;
	}

	take(now: number): boolean {
		const requestedAt = this.requestedAt;
		this.requestedAt = null;
		return requestedAt !== null && now - requestedAt <= PANEL_FOCUS_WINDOW_MS;
	}
}

// One player at a time. Every mounted panel is on the stack and only the top one owns the
// player, so a panel knows whether to create one before any iframe exists.
export class PanelStack {
	private entries: Array<number> = [];
	private nextId = 1;

	push(): number {
		const id = this.nextId;
		this.nextId += 1;
		this.entries = [...this.entries, id];
		return id;
	}

	remove(id: number): void {
		this.entries = this.entries.filter((entry) => entry !== id);
	}

	// "Watch here": the panel moves to the top and takes the player.
	claim(id: number): boolean {
		if (!this.entries.includes(id) || this.owner === id) return false;
		this.entries = [...this.entries.filter((entry) => entry !== id), id];
		return true;
	}

	get owner(): number | null {
		return this.entries.at(-1) ?? null;
	}

	get size(): number {
		return this.entries.length;
	}
}

export const MIN_VISIBLE_RATIO = 0.5;
export const HIDDEN_PAUSE_GRACE_MS = 2000;

// The player box scrolled out of view inside the call view or the sheet. YouTube allows
// automatic playback only while the player is at least half visible, so scripted starts
// wait for that. A player that is already playing gets a short grace before it pauses, so
// a quick scroll doesn't stop it.
export class PlayerVisibility {
	private ratio = 1;
	private belowSince: number | null = null;

	update(ratio: number, now: number): void {
		this.ratio = ratio;
		if (ratio >= MIN_VISIBLE_RATIO) this.belowSince = null;
		else this.belowSince ??= now;
	}

	get canStart(): boolean {
		return this.ratio >= MIN_VISIBLE_RATIO;
	}

	isHidden(now: number): boolean {
		return this.belowSince !== null && now - this.belowSince >= HIDDEN_PAUSE_GRACE_MS;
	}

	reset(): void {
		this.ratio = 1;
		this.belowSince = null;
	}
}
