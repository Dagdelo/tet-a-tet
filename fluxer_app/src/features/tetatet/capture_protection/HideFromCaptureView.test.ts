// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, it} from 'vitest';
import {getHideFromCaptureView} from './HideFromCaptureView';

describe('getHideFromCaptureView', () => {
	it('hides missing and unsupported state', () => {
		expect(getHideFromCaptureView(null).visible).toBe(false);
		expect(
			getHideFromCaptureView({supported: false, platform: 'linux', enabled: false, forced: false, active: false})
				.visible,
		).toBe(false);
	});
	it('uses preference, holds, and platform for the view', () => {
		const state = {supported: true, platform: 'win32', enabled: false, forced: false, active: false};
		expect(getHideFromCaptureView(state)).toEqual({visible: true, checked: false, disabled: false, showMacNote: false});
		expect(getHideFromCaptureView({...state, enabled: true}).checked).toBe(true);
		expect(getHideFromCaptureView({...state, forced: true, platform: 'darwin'})).toEqual({
			visible: true,
			checked: true,
			disabled: true,
			showMacNote: true,
		});
	});
});
