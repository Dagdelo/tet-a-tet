// SPDX-License-Identifier: AGPL-3.0-or-later

import {FEED_PUBLIC_KEYS} from '@electron/main/tetatet/FeedKeys';
import {encode, makeTestKey, signFeed} from '@electron/main/tetatet/FeedTestSigner';
import {
	compareBuildVersions,
	crossCheckUpdateInfo,
	type FeedName,
	type FeedVerificationInput,
	parseFeedPayload,
	verifyFeedFile,
} from '@electron/main/tetatet/FeedVerifier';
import {describe, expect, it} from 'vitest';

const key = makeTestKey('tk1');
const nextKey = makeTestKey('tk2');
const otherKey = makeTestKey('tk1');
const keys = {tk1: key.publicKey, tk2: nextKey.publicKey};

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);

const releases = {
	Assets: [
		{
			PackageId: 'tetatet_desktop',
			Version: '2026.1030.191651',
			Type: 'Full',
			FileName: 'tetatet_desktop-2026.1030.191651-full.nupkg',
			SHA1: '',
			SHA256: SHA_A,
			Size: 350_000_000,
		},
		{
			PackageId: 'tetatet_desktop',
			Version: '2026.1105.120000',
			Type: 'Full',
			FileName: 'tetatet_desktop-2026.1105.120000-full.nupkg',
			SHA1: '',
			SHA256: SHA_B,
			Size: 351_000_000,
		},
		{
			PackageId: 'tetatet_desktop',
			Version: '2026.1105.120000',
			Type: 'Delta',
			FileName: 'tetatet_desktop-2026.1105.120000-delta.nupkg',
			SHA1: '',
			SHA256: SHA_C,
			Size: 9_800_000,
		},
	],
};

const latest = {
	version: '2026.1105.120000',
	release: 'v1.2.0',
	files: {
		appimage: {
			name: 'tetatet-1.2.0-linux-x64.AppImage',
			url: 'https://pkgs.tetatet.app.br/desktop/stable/linux/x64/v1.2.0/tetatet-1.2.0-linux-x64.AppImage',
			sha256: SHA_A,
			size: 300_000_000,
		},
	},
	source: {url: 'https://tetatet.app.br/about#codigo-fonte'},
};

function releasesInput(
	overrides: Partial<FeedVerificationInput<'releases.win.json'>> = {},
): FeedVerificationInput<'releases.win.json'> {
	const bytes = encode(releases);
	return {
		name: 'releases.win.json',
		bytes,
		signature: signFeed(key, bytes, {build: '2026.1105.120000'}),
		channel: 'stable',
		target: 'win32/x64',
		keys,
		lastAccepted: null,
		...overrides,
	};
}

function latestInput(document: unknown = latest, build = '2026.1105.120000'): FeedVerificationInput<'latest'> {
	const bytes = encode(document);
	return {
		name: 'latest',
		bytes,
		signature: signFeed(key, bytes, {build, name: 'latest', target: 'linux/x64'}),
		channel: 'stable',
		target: 'linux/x64',
		keys,
		lastAccepted: null,
	};
}

function reason<N extends FeedName>(input: FeedVerificationInput<N>): string {
	const result = verifyFeedFile(input);
	return result.ok ? 'ok' : result.reason;
}

describe('verifyFeedFile', () => {
	it('accepts a correctly signed releases.win.json and reports the highest Full build', () => {
		const result = verifyFeedFile(releasesInput());
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.payload.build).toBe('2026.1105.120000');
		expect(result.accepted).toEqual({ts: 1762344000, build: '2026.1105.120000'});
		expect(result.document.assets).toHaveLength(3);
	});

	it('accepts the next key', () => {
		const bytes = encode(releases);
		expect(reason(releasesInput({signature: signFeed(nextKey, bytes, {build: '2026.1105.120000'})}))).toBe('ok');
	});

	it('accepts a signed latest with files on the feed host', () => {
		const result = verifyFeedFile(latestInput());
		expect(result.ok && result.document.files.appimage.size).toBe(300_000_000);
	});

	it('rejects a key that is not baked in', () => {
		const bytes = encode(releases);
		const signature = signFeed(key, bytes, {build: '2026.1105.120000', keyId: 'tk9'});
		expect(reason(releasesInput({signature}))).toBe('unknown-key');
	});

	it('rejects a signature from a different key under a baked key id', () => {
		const bytes = encode(releases);
		expect(reason(releasesInput({signature: signFeed(otherKey, bytes, {build: '2026.1105.120000'})}))).toBe(
			'bad-signature',
		);
	});

	it('rejects a payload changed after signing', () => {
		const signature = JSON.parse(releasesInput().signature) as {payload: string};
		const tampered = JSON.stringify({...signature, payload: signature.payload.replace('ch=stable', 'ch=test')});
		expect(reason(releasesInput({signature: tampered}))).toBe('bad-signature');
	});

	it('rejects a feed whose bytes changed after signing', () => {
		const input = releasesInput();
		const bytes = Buffer.from(input.bytes);
		bytes[bytes.length - 2] ^= 0x01;
		expect(reason({...input, bytes})).toBe('hash-mismatch');
	});

	it('rejects garbage signature files', () => {
		expect(reason(releasesInput({signature: 'not json'}))).toBe('malformed-signature');
		expect(reason(releasesInput({signature: JSON.stringify({v: 2, key_id: 'tk1', payload: '', sig: ''})}))).toBe(
			'malformed-signature',
		);
	});

	it('rejects a signature for another channel', () => {
		expect(reason(releasesInput({channel: 'test'}))).toBe('wrong-channel');
	});

	it('rejects a signature for another target', () => {
		expect(reason(releasesInput({target: 'linux/x64'}))).toBe('wrong-target');
	});

	it('rejects a signature made for another file name', () => {
		const bytes = encode(releases);
		const signature = signFeed(key, bytes, {build: '2026.1105.120000', name: 'latest'});
		expect(reason(releasesInput({signature}))).toBe('wrong-name');
	});

	it('rejects a signed build that is not the build in the file', () => {
		const bytes = encode(releases);
		expect(reason(releasesInput({signature: signFeed(key, bytes, {build: '2026.1030.191651'})}))).toBe(
			'build-mismatch',
		);
		expect(reason(latestInput(latest, '2026.1106.000000'))).toBe('build-mismatch');
	});

	it('rejects a replay of an older signed feed', () => {
		expect(reason(releasesInput({lastAccepted: {ts: 1762344001, build: '2026.1105.120000'}}))).toBe('replayed-feed');
		expect(reason(releasesInput({lastAccepted: {ts: 1, build: '2026.1106.000000'}}))).toBe('replayed-feed');
		expect(reason(releasesInput({lastAccepted: {ts: 1762344000, build: '2026.1105.120000'}}))).toBe('ok');
	});

	it('rejects off-host and non-https URLs in latest', () => {
		for (const url of [
			'https://evil.example/tetatet.AppImage',
			'http://pkgs.tetatet.app.br/x.AppImage',
			'https://pkgs.tetatet.app.br.evil.example/x.AppImage',
			'https://user@pkgs.tetatet.app.br/x.AppImage',
			'https://pkgs.tetatet.app.br:8443/x.AppImage',
		]) {
			const document = {...latest, files: {appimage: {...latest.files.appimage, url}}};
			expect(reason(latestInput(document)), url).toBe('off-host-url');
		}
	});

	it('rejects Velopack file names that are not bare', () => {
		for (const fileName of ['https://evil.example/x.nupkg', '../x.nupkg', 'v1.2.0\\x.nupkg', 'C:x.nupkg']) {
			const document = {Assets: [{...releases.Assets[1], FileName: fileName}]};
			const bytes = encode(document);
			const signature = signFeed(key, bytes, {build: '2026.1105.120000'});
			expect(reason(releasesInput({bytes, signature})), fileName).toBe('off-host-url');
		}
	});

	it('reads TetatetContentSha256 and treats a missing one as empty', () => {
		const fileName = releases.Assets[1].FileName;
		const bytes = encode({...releases, TetatetContentSha256: {[fileName]: SHA_C}});
		const result = verifyFeedFile(releasesInput({bytes, signature: signFeed(key, bytes, {build: '2026.1105.120000'})}));
		expect(result.ok && [...result.document.contentSha256]).toEqual([[fileName, SHA_C]]);
		const plain = verifyFeedFile(releasesInput());
		expect(plain.ok && plain.document.contentSha256.size).toBe(0);
	});

	it('rejects a malformed TetatetContentSha256', () => {
		const fileName = releases.Assets[1].FileName;
		for (const digests of [
			[SHA_C],
			'nope',
			{[fileName]: SHA_C.toUpperCase()},
			{[fileName]: 'c'.repeat(63)},
			{[fileName]: 42},
			{'../evil.nupkg': SHA_C},
		]) {
			const bytes = encode({...releases, TetatetContentSha256: digests});
			const signature = signFeed(key, bytes, {build: '2026.1105.120000'});
			expect(reason(releasesInput({bytes, signature})), JSON.stringify(digests)).toBe('malformed-feed');
		}
	});

	it('rejects a releases.win.json with no Full package', () => {
		const document = {Assets: [releases.Assets[2]]};
		const bytes = encode(document);
		expect(reason(releasesInput({bytes, signature: signFeed(key, bytes, {build: '2026.1105.120000'})}))).toBe(
			'malformed-feed',
		);
	});
});

describe('parseFeedPayload', () => {
	it('needs every line in order', () => {
		expect(
			parseFeedPayload(`tetatet-feed v1\nch=stable\ntarget=win32/x64\nname=latest\nbuild=1.2.3\nts=5\nsha256=${SHA_A}`),
		).toEqual({ch: 'stable', target: 'win32/x64', name: 'latest', build: '1.2.3', ts: 5, sha256: SHA_A});
		expect(
			parseFeedPayload(`tetatet-feed v1\ntarget=win32/x64\nch=stable\nname=latest\nbuild=1.2.3\nts=5\nsha256=${SHA_A}`),
		).toBeNull();
		expect(
			parseFeedPayload(
				`tetatet-feed v1\nch=stable\ntarget=win32/x64\nname=latest\nbuild=1.2.3\nts=5\nsha256=${SHA_A}\nextra=1`,
			),
		).toBeNull();
	});
});

describe('crossCheckUpdateInfo', () => {
	const verified = {
		assets: releases.Assets.map(({SHA1: _sha1, ...asset}) => asset),
		contentSha256: new Map<string, string>(),
	};
	const target = releases.Assets[1];
	const delta = releases.Assets[2];

	it('accepts what the verified feed lists', () => {
		expect(
			crossCheckUpdateInfo({TargetFullRelease: target, DeltasToTarget: [delta]}, verified, target.Version),
		).toEqual({ok: true});
	});

	it('rejects a size, hash or version that differs', () => {
		for (const changed of [
			{...delta, Size: delta.Size + 1},
			{...delta, SHA256: SHA_A},
			{...delta, SHA256: ''},
			{...delta, Version: '2026.1104.000000'},
			{...delta, FileName: 'tetatet_desktop-other-delta.nupkg'},
		]) {
			expect(
				crossCheckUpdateInfo({TargetFullRelease: target, DeltasToTarget: [changed]}, verified, target.Version).ok,
			).toBe(false);
		}
	});

	it('rejects a target that is not the signed build', () => {
		expect(
			crossCheckUpdateInfo({TargetFullRelease: releases.Assets[0], DeltasToTarget: []}, verified, target.Version).ok,
		).toBe(false);
	});
});

describe('compareBuildVersions', () => {
	it('compares numerically, leading zeros included', () => {
		expect(compareBuildVersions('2026.1105.120000', '2026.1030.191651')).toBe(1);
		expect(compareBuildVersions('2026.0105.1', '2026.105.1')).toBe(0);
		expect(compareBuildVersions('1.2', '1.2.1')).toBe(-1);
	});
});

describe('FeedKeys', () => {
	it('bakes tk1 and tk2 as 32-byte keys', () => {
		expect(Object.keys(FEED_PUBLIC_KEYS)).toEqual(['tk1', 'tk2']);
		for (const value of Object.values(FEED_PUBLIC_KEYS)) {
			expect(Buffer.from(value, 'base64')).toHaveLength(32);
		}
		const bytes = encode(releases);
		const result = verifyFeedFile({
			...releasesInput(),
			keys: FEED_PUBLIC_KEYS,
			bytes,
			signature: signFeed(key, bytes, {build: '2026.1105.120000'}),
		});
		expect(result.ok ? 'ok' : result.reason).toBe('bad-signature');
	});
});
