// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseLicenceIndex} from '@app/features/tetatet/licences/LicenceIndex';
import {
	BUNDLED_NOTICE_SOURCES,
	buildLicenceIndex,
	collectPackages,
	findPackageRoot,
	formatLicenceIndexText,
	normaliseLicenceField,
	readLicenceFiles,
} from '@app_scripts/build/rspack/tetatet/licence-notices.mjs';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

let root: string;

function write(relative: string, content: string) {
	const file = path.join(root, relative);
	fs.mkdirSync(path.dirname(file), {recursive: true});
	fs.writeFileSync(file, content);
	return file;
}

const PKG = 'node_modules/.pnpm/left-pad@1.3.0/node_modules/left-pad';

beforeAll(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), 'licence-notices-'));
	write('LICENSE', 'AGPL text');
	write(`${PKG}/package.json`, JSON.stringify({name: 'left-pad', version: '1.3.0', license: 'WTFPL'}));
	write(`${PKG}/LICENSE`, 'left-pad licence\n');
	write(`${PKG}/NOTICE.md`, 'left-pad notice');
	write(`${PKG}/dist/esm/package.json`, JSON.stringify({type: 'module'}));
	write(`${PKG}/dist/esm/index.js`, '');
	write(`${PKG}/index.js`, '');
	write('node_modules/.pnpm/bare@2.0.0/node_modules/bare/package.json', '{"name":"bare","version":"2.0.0"}');
	write('node_modules/.pnpm/bare@2.0.0/node_modules/bare/index.js', '');
	write('fluxer_app/src/App.ts', '');
	for (const source of BUNDLED_NOTICE_SOURCES) {
		for (const file of source.files) {
			write(file, `${source.name} notice`);
		}
		if (source.packageJson) {
			write(source.packageJson, JSON.stringify({name: source.name, version: '9.9.9'}));
		}
	}
});

afterAll(() => {
	fs.rmSync(root, {recursive: true, force: true});
});

describe('licence notices build plugin', () => {
	it('reads the licence field in its old and new forms', () => {
		expect(normaliseLicenceField({license: 'MIT'})).toBe('MIT');
		expect(normaliseLicenceField({license: {type: 'ISC'}})).toBe('ISC');
		expect(normaliseLicenceField({licenses: [{type: 'MIT'}, {type: 'Apache-2.0'}]})).toBe('(MIT OR Apache-2.0)');
		expect(normaliseLicenceField({})).toBe('UNKNOWN');
	});

	it('finds the named package.json above a bundled file', () => {
		const found = findPackageRoot(path.join(root, PKG, 'dist/esm/index.js'));
		expect(found?.manifest.name).toBe('left-pad');
		expect(found?.dir).toBe(path.join(root, PKG));
		expect(findPackageRoot(path.join(root, 'fluxer_app/src/App.ts'))).toBeNull();
	});

	it('reads licence and notice files in name order', () => {
		expect(readLicenceFiles(path.join(root, PKG))).toEqual(['left-pad licence', 'left-pad notice']);
	});

	it('lists each package version once, sorted by name', () => {
		const packages = collectPackages([
			path.join(root, PKG, 'index.js'),
			path.join(root, PKG, 'dist/esm/index.js'),
			path.join(root, 'node_modules/.pnpm/bare@2.0.0/node_modules/bare/index.js'),
			path.join(root, 'fluxer_app/src/App.ts'),
		]);
		expect(packages.map((entry: {manifest: {name: string}}) => entry.manifest.name)).toEqual(['bare', 'left-pad']);
	});

	it('builds an index the app can parse and a text file with every licence', () => {
		const index = buildLicenceIndex({
			resources: [
				path.join(root, PKG, 'index.js'),
				path.join(root, 'node_modules/.pnpm/bare@2.0.0/node_modules/bare/index.js'),
			],
			monorepoRoot: root,
		});
		expect(parseLicenceIndex(index)).not.toBeNull();
		expect(index.texts[index.app.text]).toBe('AGPL text');
		expect(index.packages).toEqual([
			{name: 'bare', version: '2.0.0', license: 'UNKNOWN', homepage: undefined, texts: []},
			expect.objectContaining({name: 'left-pad', version: '1.3.0', license: 'WTFPL'}),
		]);
		expect(index.bundled.find((entry: {name: string}) => entry.name === 'livekit-client')).toMatchObject({
			version: '9.9.9',
			license: 'Apache-2.0',
		});
		const text = formatLicenceIndexText(index);
		expect(text).toContain('AGPL text');
		expect(text).toContain('left-pad 1.3.0 (WTFPL)');
		expect(text).toContain('left-pad notice');
		expect(text).toContain('Twemoji notice');
	});

	it('fails the build when a hand-listed notice is missing', () => {
		const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'licence-notices-empty-'));
		fs.writeFileSync(path.join(empty, 'LICENSE'), 'AGPL text');
		try {
			expect(() => buildLicenceIndex({resources: [], monorepoRoot: empty})).toThrow(/is missing/);
		} finally {
			fs.rmSync(empty, {recursive: true, force: true});
		}
	});
});

describe('app-proxy image build', () => {
	// The image builds the app from a partial copy of the repo, so every notice the plugin reads has
	// to be copied into the build stage, or the release build fails.
	it('copies every notice file into the build stage', () => {
		const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
		const dockerfile = fs.readFileSync(path.join(repoRoot, 'fluxer_app_proxy/Dockerfile'), 'utf8');
		const copied = dockerfile
			.split('\n')
			.filter((line) => line.startsWith('COPY ') && !line.includes('--from'))
			.flatMap((line) => line.split(/\s+/).slice(1, -1));
		const needed = ['LICENSE', ...BUNDLED_NOTICE_SOURCES.flatMap((source) => source.files)];
		const missing = needed.filter(
			(file) => !copied.some((source) => source === file || (source.endsWith('/') && file.startsWith(source))),
		);
		expect(missing).toEqual([]);
	});
});
