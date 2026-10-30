// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	CaptionsController,
	captionsLanguage,
	captionsPlayerVars,
} from '@app/features/tetatet/watch_party/WatchPartyCaptions';
import {describe, expect, it} from 'vitest';

describe('CaptionsController', () => {
	it('applies on the toggle, when the player is ready and after a load or cue', () => {
		const controller = new CaptionsController();
		expect(controller.shouldApply('toggle')).toBe(true);
		expect(controller.shouldApply('ready')).toBe(true);
		expect(controller.shouldApply('video')).toBe(true);
	});

	it('applies on the first onApiChange after a video, not on later ones', () => {
		const controller = new CaptionsController();
		expect(controller.shouldApply('api-change')).toBe(false);
		controller.shouldApply('video');
		expect(controller.shouldApply('api-change')).toBe(true);
		expect(controller.shouldApply('api-change')).toBe(false);
	});

	it('never applies on a tick', () => {
		const controller = new CaptionsController();
		controller.shouldApply('video');
		expect(controller.shouldApply('tick')).toBe(false);
		expect(controller.shouldApply('api-change')).toBe(true);
	});
});

describe('captions fallback', () => {
	it('uses player parameters, which only a new player reads', () => {
		expect(captionsPlayerVars(true, 'pt')).toEqual({cc_load_policy: 1, cc_lang_pref: 'pt'});
		expect(captionsPlayerVars(false, 'pt')).toEqual({});
	});

	it('takes the primary subtag of the locale', () => {
		expect(captionsLanguage('pt-BR')).toBe('pt');
		expect(captionsLanguage('en_US')).toBe('en');
		expect(captionsLanguage('zh-TW')).toBe('zh');
		expect(captionsLanguage('')).toBe('en');
	});
});
