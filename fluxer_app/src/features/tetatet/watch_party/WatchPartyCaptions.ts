// SPDX-License-Identifier: AGPL-3.0-or-later

// When to apply the local captions preference to the player. Nothing here is synced.
// Applying happens on the toggle, once the player is ready, after each load or cue, and on
// the first `onApiChange` after those (the captions module loads per video). Never on a
// timer, and not on later `onApiChange` events: if someone uses the CC button in the
// YouTube controls, we leave their choice alone until the next video.
export type CaptionsEvent = 'toggle' | 'ready' | 'video' | 'api-change' | 'tick';

export class CaptionsController {
	private armed = false;

	shouldApply(event: CaptionsEvent): boolean {
		switch (event) {
			case 'toggle':
				return true;
			case 'ready':
			case 'video':
				this.armed = true;
				return true;
			case 'api-change':
				if (!this.armed) return false;
				this.armed = false;
				return true;
			case 'tick':
				return false;
		}
	}
}

// The primary subtag of the app locale: `pt` for `pt-BR`.
export function captionsLanguage(locale: string): string {
	const primary = locale.split(/[-_]/)[0]?.toLowerCase() ?? '';
	return /^[a-z]{2,3}$/.test(primary) ? primary : 'en';
}

// Player parameters for a new player. They are the fallback when the module calls are
// missing, and they only take effect when a player is created, not on a video change.
export function captionsPlayerVars(enabled: boolean, language: string): Record<string, string | number> {
	return enabled ? {cc_load_policy: 1, cc_lang_pref: language} : {};
}
