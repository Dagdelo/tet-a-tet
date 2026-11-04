// SPDX-License-Identifier: AGPL-3.0-or-later

import {comboListToAriaKeyShortcuts} from '@app/features/tetatet/layout/AriaKeyShortcuts';
import {describe, expect, it} from 'vitest';

describe('comboListToAriaKeyShortcuts', () => {
	it('maps the default binding per platform', () => {
		const combos = [{key: '\\', ctrlOrMeta: true}];
		expect(comboListToAriaKeyShortcuts(combos, false)).toBe('Control+\\');
		expect(comboListToAriaKeyShortcuts(combos, true)).toBe('Meta+\\');
	});

	it('follows a custom binding', () => {
		expect(comboListToAriaKeyShortcuts([{key: 'b', ctrl: true, shift: true}], false)).toBe('Control+Shift+B');
		expect(comboListToAriaKeyShortcuts([{key: 'ArrowLeft', alt: true}], false)).toBe('Alt+ArrowLeft');
	});

	it('lists several bindings and omits the attribute when none is active', () => {
		expect(
			comboListToAriaKeyShortcuts(
				[
					{key: 'a', alt: true},
					{key: 'b', alt: true},
				],
				false,
			),
		).toBe('Alt+A Alt+B');
		expect(comboListToAriaKeyShortcuts([], false)).toBeUndefined();
	});
});
