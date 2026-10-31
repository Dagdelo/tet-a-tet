// SPDX-License-Identifier: AGPL-3.0-or-later

import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {InvalidNupkgError, nupkgContentDigest} from '@electron/main/tetatet/NupkgDigest';
import vector from '@electron/main/tetatet/nupkg-content-digest-vector.json';
import {buildZip, type TestEntry} from '@electron/main/tetatet/TestZip';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

function sha256(text: string | Buffer): string {
	return createHash('sha256').update(text).digest('hex');
}

const NUSPEC = Buffer.from('<?xml version="1.0"?><package><metadata><id>tetatet_desktop</id></metadata></package>');
const EXE = Buffer.from('MZ'.repeat(5000));
const EMPTY = Buffer.alloc(0);
const CONTENT: ReadonlyArray<TestEntry> = [
	{name: 'tetatet_desktop.nuspec', data: NUSPEC},
	{name: 'lib/app/', data: EMPTY},
	{name: 'lib/app/tetatet.exe', data: EXE},
	{name: 'lib/app/resources/empty.txt', data: EMPTY},
	{name: 'lib/app/locales/pt-BR.pak', data: Buffer.from('olá, mundo')},
];

let work: string;

beforeEach(() => {
	work = mkdtempSync(path.join(os.tmpdir(), 'nupkg-digest-'));
});

afterEach(() => {
	rmSync(work, {recursive: true, force: true});
});

function write(name: string, bytes: Buffer): string {
	const file = path.join(work, name);
	writeFileSync(file, bytes);
	return file;
}

describe('nupkgContentDigest', () => {
	// The same file as tetatet-deploy tests/nupkg-content-digest-vector.json, so the publisher and the app
	// agree on every digest and every refusal.
	it.each(vector.cases.filter((entry) => entry.expect === 'ok'))('matches the shared vector: $desc', async (entry) => {
		const file = write('vector.nupkg', Buffer.from(entry.zip_b64, 'base64'));
		expect(await nupkgContentDigest(file)).toBe(entry.content_sha256);
	});

	it.each(vector.cases.filter((entry) => entry.expect === 'refuse'))(
		'refuses like the shared vector: $desc',
		async (entry) => {
			const file = write('vector.nupkg', Buffer.from(entry.zip_b64, 'base64'));
			await expect(nupkgContentDigest(file)).rejects.toBeInstanceOf(InvalidNupkgError);
		},
	);

	it('gives the same digest for the same contents in another order, compression and container', async () => {
		const firstBytes = buildZip(CONTENT);
		const reordered = [...CONTENT].reverse().map((entry) => ({...entry, method: 0 as const, comment: 'x'}));
		const secondBytes = buildZip(reordered, {
			zip64: true,
			prefix: Buffer.from('junk before'),
			archiveComment: 'a comment',
		});
		expect(sha256(secondBytes)).not.toBe(sha256(firstBytes));
		const first = write('first.nupkg', firstBytes);
		const second = write('second.nupkg', secondBytes);
		expect(await nupkgContentDigest(second)).toBe(await nupkgContentDigest(first));
	});

	it('changes when a content byte or a name changes', async () => {
		const base = await nupkgContentDigest(write('base.nupkg', buildZip(CONTENT)));
		const content = CONTENT.map((entry) =>
			entry.name === 'lib/app/tetatet.exe' ? {...entry, data: Buffer.concat([EXE, Buffer.from('!')])} : entry,
		);
		const renamed = CONTENT.map((entry) =>
			entry.name === 'lib/app/tetatet.exe' ? {...entry, name: 'lib/app/tetatet2.exe'} : entry,
		);
		expect(await nupkgContentDigest(write('content.nupkg', buildZip(content)))).not.toBe(base);
		expect(await nupkgContentDigest(write('renamed.nupkg', buildZip(renamed)))).not.toBe(base);
	});

	it('accepts a name with a .. inside a segment', async () => {
		const file = write('dots.nupkg', buildZip([...CONTENT, {name: 'lib/app/a..b.txt', data: EXE}]));
		await expect(nupkgContentDigest(file)).resolves.toMatch(/^[0-9a-f]{64}$/u);
	});

	it('rejects a damaged entry and a file that is not a zip', async () => {
		const zip = buildZip([{name: 'a.txt', data: Buffer.from('hello world'), method: 0}]);
		const flipped = Buffer.from(zip);
		flipped[30 + 'a.txt'.length] ^= 0xff;
		await expect(nupkgContentDigest(write('crc.nupkg', flipped))).rejects.toBeInstanceOf(InvalidNupkgError);
		await expect(
			nupkgContentDigest(write('text.nupkg', Buffer.from('not a zip at all, sorry'))),
		).rejects.toBeInstanceOf(InvalidNupkgError);
		const deflated = buildZip([{name: 'a.txt', data: Buffer.from('hello world'.repeat(50))}]);
		const garbled = Buffer.from(deflated);
		garbled.fill(0xff, 30 + 'a.txt'.length, 30 + 'a.txt'.length + 4);
		await expect(nupkgContentDigest(write('deflate.nupkg', garbled))).rejects.toBeInstanceOf(InvalidNupkgError);
	});

	it('keeps a leading U+FEFF in a name', async () => {
		const plain = await nupkgContentDigest(write('plain.nupkg', buildZip([{name: 'a.txt', data: EXE}])));
		const bom = await nupkgContentDigest(write('bom.nupkg', buildZip([{name: '\ufeffa.txt', data: EXE}])));
		expect(bom).not.toBe(plain);
		expect(bom).toBe(sha256(Buffer.from(`\ufeffa.txt\t${sha256(EXE)}\n`, 'utf8')));
	});

	it('throws file errors as they are, not as a bad package', async () => {
		const missing = await nupkgContentDigest(path.join(work, 'missing.nupkg')).catch((error: unknown) => error);
		expect(missing).not.toBeInstanceOf(InvalidNupkgError);
		expect((missing as {code?: string}).code).toBe('ENOENT');
		const directory = await nupkgContentDigest(work).catch((error: unknown) => error);
		expect(directory).not.toBeInstanceOf(InvalidNupkgError);
		expect(directory).toBeInstanceOf(Error);
	});
});
