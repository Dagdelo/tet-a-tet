// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterEach, expect, test, vi} from 'vitest';

vi.mock('@app/features/app/config/Config', () => ({default: {RELEASE_CHANNEL: 'stable'}}));
vi.mock('@app/features/i18n/utils/IntlCache', () => ({formatNumber: String}));
vi.mock('@app/features/user/utils/LocaleUtils', () => ({getCurrentLocale: () => 'en-US'}));

import {updateDocumentTitleBadge} from '@app/features/window/hooks/useFluxerDocumentTitle';

afterEach(() => vi.unstubAllGlobals());

test('uses tetatet in the document title, including unread badges', () => {
	const document = {title: ''};
	vi.stubGlobal('document', document);
	updateDocumentTitleBadge(0, false);
	expect(document.title).toBe('tetatet');
	updateDocumentTitleBadge(2, true);
	expect(document.title).toBe('(2) tetatet');
	updateDocumentTitleBadge(0, false);
});
