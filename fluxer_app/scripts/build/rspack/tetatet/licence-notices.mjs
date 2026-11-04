// SPDX-License-Identifier: AGPL-3.0-or-later

import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LICENCE_INDEX_LINK_ATTRIBUTE = 'data-tetatet-licences';

const LICENCE_FILE_PATTERN = /^(licen[cs]e|copying|notice|copyright|third[-_]?party[-_]?notices)([-._].*)?$/iu;

// Licence texts the bundle needs that no package.json points at: vendored code, fonts, WASM
// crates, models and artwork. Paths are relative to the monorepo root.
export const BUNDLED_NOTICE_SOURCES = [
	{
		name: 'livekit-client',
		license: 'Apache-2.0',
		packageJson: 'fluxer_app/pkgs/livekit-client/package.json',
		files: ['fluxer_app/pkgs/livekit-client/LICENSE', 'fluxer_app/pkgs/livekit-client/NOTICE'],
	},
	{
		name: 'IBM Plex Sans (Fluxer Sans)',
		license: 'OFL-1.1',
		files: ['packages/fonts/NOTICE.md', 'packages/fonts/LICENSE-IBM-PLEX.txt'],
	},
	{
		name: 'Noto Sans',
		license: 'OFL-1.1',
		files: ['fluxer_app/src/app/fonts/fallback/LICENSE-OFL-1.1.txt'],
	},
	{
		name: 'Radio Canada Big',
		license: 'OFL-1.1',
		files: ['fluxer_app/src/app/fonts/radio_canada_big/LICENSE-OFL-1.1.txt'],
	},
	{
		name: 'Zstandard (libfluxcore)',
		license: 'BSD-3-Clause',
		files: [
			'fluxer_app/rust/libfluxcore/NOTICE.md',
			'fluxer_app/rust/libfluxcore/LICENSE-ZSTD.txt',
			'fluxer_app/rust/libfluxcore/LICENSE-ZSTD-SYS.txt',
			'fluxer_app/rust/libfluxcore/LICENSE-ZSTD-RS.txt',
		],
	},
	{
		name: 'libwebp (libfluxwebp)',
		license: 'BSD-3-Clause',
		files: [
			'fluxer_app/rust/libfluxwebp/NOTICE.md',
			'fluxer_app/rust/libfluxwebp/LICENSE-LIBWEBP.txt',
			'fluxer_app/rust/libfluxwebp/PATENTS-LIBWEBP.txt',
			'fluxer_app/rust/libfluxwebp/LICENSE-LIBWEBP-SYS.txt',
			'fluxer_app/rust/libfluxwebp/simd/LICENSE',
		],
	},
	{
		name: 'Noise suppression (RNNoise, GTCRN, SpeexDSP, DeepFilterNet)',
		files: [
			'fluxer_app/src/features/voice/utils/noise_suppression/NOTICE.md',
			'fluxer_app/src/features/voice/utils/noise_suppression/deepfilternet3/NOTICE.md',
			'fluxer_app/src/features/voice/utils/noise_suppression/deepfilternet3/LICENSE-MIT',
			'fluxer_app/src/features/voice/utils/noise_suppression/deepfilternet3/LICENSE-APACHE',
		],
	},
	{
		name: 'Camera effect models',
		files: ['fluxer_app/src/features/voice/utils/camera-effects/models/NOTICE.txt'],
	},
	{
		name: 'Tracking URL rules',
		files: ['fluxer_app/src/features/messaging/utils/TrackingUrlSanitizer.LICENSE.txt'],
	},
	{
		name: 'Unicode data',
		license: 'Unicode-3.0',
		files: ['fluxer_app/src/features/search/utils/LICENSE-UNICODE-3.0.txt'],
	},
	{
		name: 'Twemoji',
		license: 'CC-BY-4.0',
		files: ['fluxer_static/emoji/LICENSE', 'fluxer_static/emoji/NOTICE.md'],
	},
	{
		name: 'Artwork (Hero Patterns, oneko.js, Material Icons)',
		files: ['fluxer_static/THIRD_PARTY_LICENSES.md'],
	},
];

export function normaliseLicenceField(manifest) {
	const {license, licenses} = manifest;
	if (typeof license === 'string' && license.trim() !== '') {
		return license.trim();
	}
	if (license && typeof license === 'object' && typeof license.type === 'string') {
		return license.type;
	}
	if (Array.isArray(licenses)) {
		const types = licenses
			.map((entry) => (typeof entry === 'string' ? entry : entry?.type))
			.filter((type) => typeof type === 'string' && type !== '');
		if (types.length > 0) {
			return types.length === 1 ? types[0] : `(${types.join(' OR ')})`;
		}
	}
	return 'UNKNOWN';
}

function readManifest(file) {
	try {
		return JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch {
		return null;
	}
}

// Walks up from a bundled file to the package.json that names its package. Nested package.json
// files that only set "type" or "sideEffects" have no name and are skipped.
export function findPackageRoot(resource) {
	const marker = `${path.sep}node_modules${path.sep}`;
	if (!resource.includes(marker)) {
		return null;
	}
	let dir = path.dirname(resource);
	while (path.basename(dir) !== 'node_modules' && dir !== path.dirname(dir)) {
		const manifest = readManifest(path.join(dir, 'package.json'));
		if (manifest && typeof manifest.name === 'string' && typeof manifest.version === 'string') {
			return {dir, manifest};
		}
		dir = path.dirname(dir);
	}
	return null;
}

export function readLicenceFiles(dir) {
	let entries;
	try {
		entries = fs.readdirSync(dir, {withFileTypes: true});
	} catch {
		return [];
	}
	return entries
		.filter((entry) => entry.isFile() && LICENCE_FILE_PATTERN.test(entry.name))
		.map((entry) => entry.name)
		.sort()
		.map((name) => fs.readFileSync(path.join(dir, name), 'utf8').trim())
		.filter((text) => text !== '');
}

function homepageOf(manifest) {
	if (typeof manifest.homepage === 'string') {
		return manifest.homepage;
	}
	const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
	return typeof repository === 'string' ? repository : undefined;
}

class TextStore {
	constructor() {
		/** @type {Record<string, string>} */
		this.texts = {};
	}

	add(text) {
		const id = createHash('sha256').update(text).digest('hex').slice(0, 16);
		this.texts[id] = text;
		return id;
	}
}

export function collectPackages(resources) {
	const packages = new Map();
	for (const resource of resources) {
		const root = findPackageRoot(resource);
		if (!root) {
			continue;
		}
		const key = `${root.manifest.name}@${root.manifest.version}`;
		if (!packages.has(key)) {
			packages.set(key, root);
		}
	}
	return [...packages.values()].sort(
		(a, b) => a.manifest.name.localeCompare(b.manifest.name) || a.manifest.version.localeCompare(b.manifest.version),
	);
}

export function buildLicenceIndex({resources, monorepoRoot}) {
	const store = new TextStore();
	const appLicencePath = path.join(monorepoRoot, 'LICENSE');
	const app = {
		license: 'AGPL-3.0-or-later',
		text: store.add(fs.readFileSync(appLicencePath, 'utf8').trim()),
	};
	const packages = collectPackages(resources).map(({dir, manifest}) => ({
		name: manifest.name,
		version: manifest.version,
		license: normaliseLicenceField(manifest),
		homepage: homepageOf(manifest),
		texts: readLicenceFiles(dir).map((text) => store.add(text)),
	}));
	const bundled = BUNDLED_NOTICE_SOURCES.map((source) => {
		const manifest = source.packageJson ? readManifest(path.join(monorepoRoot, source.packageJson)) : null;
		const texts = source.files.map((file) => {
			const fullPath = path.join(monorepoRoot, file);
			if (!fs.existsSync(fullPath)) {
				throw new Error(`LicenceNoticesPlugin: ${fullPath} is missing. The bundle may not ship without it.`);
			}
			return store.add(fs.readFileSync(fullPath, 'utf8').trim());
		});
		return {
			name: source.name,
			version: manifest?.version,
			license: source.license ?? (manifest ? normaliseLicenceField(manifest) : undefined),
			texts,
		};
	});
	return {app, packages, bundled, texts: store.texts};
}

export function formatLicenceIndexText(index) {
	const rule = '-'.repeat(72);
	const sections = [
		`tetatet is a modified version of Fluxer, licensed under ${index.app.license}.`,
		index.texts[index.app.text],
	];
	for (const entry of [...index.packages, ...index.bundled]) {
		const heading = [entry.name, entry.version, entry.license && `(${entry.license})`].filter(Boolean).join(' ');
		const body =
			entry.texts.length > 0
				? entry.texts.map((id) => index.texts[id]).join('\n\n')
				: 'The package ships no licence file. See its licence field above.';
		sections.push(`${heading}\n${entry.homepage ?? ''}`.trim(), body);
	}
	return `${sections.join(`\n\n${rule}\n\n`)}\n`;
}

function hashedName(base, extension, content) {
	const hash = createHash('sha256').update(content).digest('hex').slice(0, 16);
	return `assets/${base}.${hash}${extension}`;
}

function collectResources(modules, into) {
	for (const module of modules) {
		if (module.modules) {
			collectResources(module.modules, into);
		}
		const resource = module.nameForCondition?.();
		if (resource) {
			into.add(resource);
		}
	}
	return into;
}

// Writes the licence of every npm package in this compilation, plus the hand-listed notices
// above, to a JSON index for the Licences view and a plain-text file, and links both from
// index.html with rel="license".
class LicenceNoticesPlugin {
	constructor({monorepoRoot}) {
		this.monorepoRoot = monorepoRoot;
	}

	apply(compiler) {
		const {Compilation, HtmlRspackPlugin, sources} = compiler.rspack;
		compiler.hooks.thisCompilation.tap('LicenceNoticesPlugin', (compilation) => {
			let emitted = null;
			HtmlRspackPlugin.getCompilationHooks(compilation).alterAssetTagGroups.tap('LicenceNoticesPlugin', (data) => {
				if (emitted) {
					data.headTags.push(
						{
							tagName: 'link',
							voidTag: true,
							attributes: {
								rel: 'license',
								type: 'application/json',
								href: `${data.publicPath}${emitted.json}`,
								[LICENCE_INDEX_LINK_ATTRIBUTE]: 'index',
							},
						},
						{
							tagName: 'link',
							voidTag: true,
							attributes: {rel: 'license', type: 'text/plain', href: `${data.publicPath}${emitted.text}`},
						},
					);
				}
				return data;
			});
			compilation.hooks.processAssets.tap(
				{name: 'LicenceNoticesPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL},
				() => {
					const resources = collectResources(compilation.modules, new Set());
					const index = buildLicenceIndex({resources, monorepoRoot: this.monorepoRoot});
					const json = JSON.stringify(index);
					const text = formatLicenceIndexText(index);
					emitted = {
						json: hashedName('licences', '.json', json),
						text: hashedName('THIRD-PARTY-NOTICES', '.txt', text),
					};
					compilation.emitAsset(emitted.json, new sources.RawSource(json));
					compilation.emitAsset(emitted.text, new sources.RawSource(text));
				},
			);
		});
	}
}

export function licenceNoticesPlugin(options) {
	return new LicenceNoticesPlugin(options);
}
