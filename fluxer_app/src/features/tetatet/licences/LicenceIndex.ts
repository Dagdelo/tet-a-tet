// SPDX-License-Identifier: AGPL-3.0-or-later

// Shape written by fluxer_app/scripts/build/rspack/tetatet/licence-notices.mjs. Each licence
// text is stored once in `texts` and referenced by id.
export interface LicenceEntry {
	name: string;
	version?: string;
	license?: string;
	homepage?: string;
	texts: Array<string>;
}

export interface LicenceIndex {
	app: {license: string; text: string};
	packages: Array<LicenceEntry>;
	bundled: Array<LicenceEntry>;
	texts: Record<string, string>;
}

export const LICENCE_INDEX_SELECTOR = 'link[rel="license"][data-tetatet-licences="index"]';

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
	return value === undefined || typeof value === 'string';
}

function isEntry(value: unknown): value is LicenceEntry {
	return (
		isRecord(value) &&
		typeof value.name === 'string' &&
		isOptionalString(value.version) &&
		isOptionalString(value.license) &&
		isOptionalString(value.homepage) &&
		Array.isArray(value.texts) &&
		value.texts.every((id) => typeof id === 'string')
	);
}

export function parseLicenceIndex(value: unknown): LicenceIndex | null {
	if (!isRecord(value) || !isRecord(value.app) || !isRecord(value.texts)) {
		return null;
	}
	const {app, packages, bundled, texts} = value;
	if (typeof app.license !== 'string' || typeof app.text !== 'string') {
		return null;
	}
	if (!Array.isArray(packages) || !packages.every(isEntry) || !Array.isArray(bundled) || !bundled.every(isEntry)) {
		return null;
	}
	if (!Object.values(texts).every((text) => typeof text === 'string')) {
		return null;
	}
	return {
		app: {license: app.license, text: app.text},
		packages,
		bundled,
		texts: texts as Record<string, string>,
	};
}

export function findLicenceIndexUrl(doc: Pick<Document, 'querySelector'>): string | null {
	const link = doc.querySelector<HTMLLinkElement>(LICENCE_INDEX_SELECTOR);
	return link?.href || null;
}

export async function loadLicenceIndex(
	doc: Pick<Document, 'querySelector'> = document,
	fetchImpl: typeof fetch = fetch,
): Promise<LicenceIndex | null> {
	const url = findLicenceIndexUrl(doc);
	if (!url) {
		return null;
	}
	const response = await fetchImpl(url, {credentials: 'omit'});
	if (!response.ok) {
		throw new Error(`Licence index request failed with ${response.status}`);
	}
	return parseLicenceIndex(await response.json());
}
