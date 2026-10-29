// SPDX-License-Identifier: AGPL-3.0-or-later

import azulejoCss from '@app/features/theme/bundled/tetatet-azulejo.css?raw';
import bancoDeConversaCss from '@app/features/theme/bundled/tetatet-banco-de-conversa.css?raw';
import espelhoCss from '@app/features/theme/bundled/tetatet-espelho.css?raw';
import porcelanaCss from '@app/features/theme/bundled/tetatet-porcelana.css?raw';
import puxaUmaCadeiraCss from '@app/features/theme/bundled/tetatet-puxa-uma-cadeira.css?raw';
import teteBecheCss from '@app/features/theme/bundled/tetatet-tete-beche.css?raw';
import type {ThemeLibraryTheme} from '@app/features/theme/state/ThemeLibrary';
import {parseThemeMetadata} from '@app/features/theme/utils/ThemeCssUtils';

// Ids are stable: enabled-theme lists store them, and they sync across devices.
const BUNDLED_THEME_SOURCES: ReadonlyArray<{id: string; fileName: string; css: string}> = [
	{id: 'tetatet-azulejo', fileName: 'tetatet-azulejo.css', css: azulejoCss},
	{id: 'tetatet-espelho', fileName: 'tetatet-espelho.css', css: espelhoCss},
	{id: 'tetatet-tete-beche', fileName: 'tetatet-tete-beche.css', css: teteBecheCss},
	{id: 'tetatet-banco-de-conversa', fileName: 'tetatet-banco-de-conversa.css', css: bancoDeConversaCss},
	{id: 'tetatet-puxa-uma-cadeira', fileName: 'tetatet-puxa-uma-cadeira.css', css: puxaUmaCadeiraCss},
	{id: 'tetatet-porcelana', fileName: 'tetatet-porcelana.css', css: porcelanaCss},
];

let bundledThemes: ReadonlyArray<ThemeLibraryTheme> | null = null;

export function getBundledThemes(): Array<ThemeLibraryTheme> {
	bundledThemes ??= BUNDLED_THEME_SOURCES.map(({id, fileName, css}) => {
		const metadata = parseThemeMetadata(css, id);
		return {
			id,
			name: metadata.name,
			description: metadata.description,
			author: metadata.author,
			version: metadata.version,
			tags: metadata.tags,
			css,
			fileName,
			source: 'bundled',
			createdAt: 0,
			updatedAt: 0,
		};
	});
	return [...bundledThemes];
}

export function isBundledTheme(theme: Pick<ThemeLibraryTheme, 'source'>): boolean {
	return theme.source === 'bundled';
}
