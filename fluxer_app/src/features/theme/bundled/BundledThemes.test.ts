// SPDX-License-Identifier: AGPL-3.0-or-later

import {getBundledThemes, isBundledTheme} from '@app/features/theme/bundled/BundledThemes';
import {isLinkedThemeReadOnly} from '@app/features/theme_settings/utils/LinkedThemeFile';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/theme/state/ThemeLibrary', () => ({
	default: {canWatchLinkedFiles: false},
}));
vi.mock('@lingui/core/macro', () => ({msg: (descriptor: unknown) => descriptor}));

// Ids are stored in enabled-theme lists and synced across devices, so they must never change.
const EXPECTED_THEMES = [
	{id: 'tetatet-azulejo', name: 'Tetatet Azulejo'},
	{id: 'tetatet-espelho', name: 'Tetatet Espelho'},
	{id: 'tetatet-tete-beche', name: 'Tetatet Tete-beche'},
	{id: 'tetatet-banco-de-conversa', name: 'Tetatet | Banco de conversa'},
	{id: 'tetatet-puxa-uma-cadeira', name: 'Tetatet | Puxa uma cadeira'},
	{id: 'tetatet-porcelana', name: 'Tetatet - porcelana de conversa'},
];

describe('bundled themes', () => {
	it('loads all six with stable ids and the names from their @name headers', () => {
		const themes = getBundledThemes();
		expect(themes.map(({id, name}) => ({id, name}))).toEqual(EXPECTED_THEMES);
		for (const theme of themes) {
			expect(theme.fileName).toBe(`${theme.id}.css`);
			expect(theme.css).toContain(`@name ${theme.name}`);
			expect(theme.css).toContain(':root');
		}
	});

	it('returns a fresh array each call', () => {
		const first = getBundledThemes();
		first.pop();
		expect(getBundledThemes()).toHaveLength(EXPECTED_THEMES.length);
	});

	it('marks them as bundled and read-only', () => {
		for (const theme of getBundledThemes()) {
			expect(theme.source).toBe('bundled');
			expect(isBundledTheme(theme)).toBe(true);
			expect(isLinkedThemeReadOnly(theme)).toBe(true);
		}
	});

	it('leaves a user copy of a bundled theme editable', () => {
		const [theme] = getBundledThemes();
		const copy = {...theme!, id: 'copy', source: 'import' as const};
		expect(isBundledTheme(copy)).toBe(false);
		expect(isLinkedThemeReadOnly(copy)).toBe(false);
	});
});
