// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	findLicenceIndexUrl,
	LICENCE_INDEX_SELECTOR,
	loadLicenceIndex,
	parseLicenceIndex,
} from '@app/features/tetatet/licences/LicenceIndex';
import {describe, expect, it, vi} from 'vitest';

const INDEX = {
	app: {license: 'AGPL-3.0-or-later', text: 'a'},
	packages: [{name: 'mobx', version: '7.0.3', license: 'MIT', homepage: 'https://mobx.js.org', texts: ['b']}],
	bundled: [{name: 'Twemoji', license: 'CC-BY-4.0', texts: ['c']}],
	texts: {a: 'AGPL text', b: 'MIT text', c: 'CC-BY text'},
};

function docWith(href: string | null) {
	return {
		querySelector: (selector: string) => {
			expect(selector).toBe(LICENCE_INDEX_SELECTOR);
			return href === null ? null : {href};
		},
	} as unknown as Pick<Document, 'querySelector'>;
}

describe('parseLicenceIndex', () => {
	it('accepts the shape the build writes', () => {
		expect(parseLicenceIndex(INDEX)).toEqual(INDEX);
	});

	it('rejects malformed data', () => {
		expect(parseLicenceIndex(null)).toBeNull();
		expect(parseLicenceIndex({...INDEX, app: {license: 'AGPL-3.0-or-later'}})).toBeNull();
		expect(parseLicenceIndex({...INDEX, packages: [{name: 'x', texts: [1]}]})).toBeNull();
		expect(parseLicenceIndex({...INDEX, bundled: 'none'})).toBeNull();
		expect(parseLicenceIndex({...INDEX, texts: {a: 1}})).toBeNull();
	});
});

describe('loadLicenceIndex', () => {
	it('finds the index from the rel="license" link', () => {
		expect(findLicenceIndexUrl(docWith('https://chat.example/assets/licences.0123.json'))).toBe(
			'https://chat.example/assets/licences.0123.json',
		);
		expect(findLicenceIndexUrl(docWith(null))).toBeNull();
	});

	it('fetches and parses the index', async () => {
		const fetchImpl = vi.fn(async () => new Response(JSON.stringify(INDEX)));
		await expect(loadLicenceIndex(docWith('https://chat.example/i.json'), fetchImpl)).resolves.toEqual(INDEX);
		expect(fetchImpl).toHaveBeenCalledWith('https://chat.example/i.json', {credentials: 'omit'});
	});

	it('returns null without a link and throws on a failed request', async () => {
		const fetchImpl = vi.fn(async () => new Response('', {status: 404}));
		await expect(loadLicenceIndex(docWith(null), fetchImpl)).resolves.toBeNull();
		expect(fetchImpl).not.toHaveBeenCalled();
		await expect(loadLicenceIndex(docWith('https://chat.example/i.json'), fetchImpl)).rejects.toThrow('404');
	});
});
