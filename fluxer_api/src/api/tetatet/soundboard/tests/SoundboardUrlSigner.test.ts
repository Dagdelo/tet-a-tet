// SPDX-License-Identifier: AGPL-3.0-or-later
import {describe, expect, it} from 'vitest';
import {deriveSoundboardUrlKey, signSoundboardUrl, verifySoundboardUrl} from '../SoundboardUrlSigner';

const secret = 'test-media-proxy-secret';
const claims = {
	soundId: '1300000000000000001',
	hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
	userId: '1300000000000000002',
	expiresAtSeconds: 1767225600,
};
describe('soundboard URL signatures', () => {
	it('matches the shared vector and verifies claims', () => {
		expect(deriveSoundboardUrlKey(secret).toString('hex')).toBe(
			'f94f48edb1743c851297979b29fa3ed6d82145580654c1fd1fe3eafe930591d7',
		);
		const url = signSoundboardUrl(claims, {secret, mediaEndpoint: 'https://example.com'});
		expect(new URL(url).searchParams.get('hm')).toBe('jk09gBDiQTndLDXjpg1n_GIqP7Rk2vnKCxd2SCdPYXk');
		const verify = (u: string, nowSeconds = claims.expiresAtSeconds) => verifySoundboardUrl(u, {secret, nowSeconds});
		expect(verify(url)).toEqual(claims);
		for (const bad of [
			url.replace(claims.soundId, '1'),
			url.replace(claims.userId, '2'),
			url.replace(claims.hash, 'a'.repeat(64)),
			url.replace('1767225600', '1767225601'),
			`${url}&other=1`,
			`${url}&u=1`,
		])
			expect(verify(bad)).toBeNull();
		expect(verify(url, claims.expiresAtSeconds + 1)).toBeNull();
		expect(verify(url, claims.expiresAtSeconds - 601)).toBeNull();
	});
});
