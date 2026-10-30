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
