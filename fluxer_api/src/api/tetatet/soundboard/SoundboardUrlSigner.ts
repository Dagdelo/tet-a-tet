// SPDX-License-Identifier: AGPL-3.0-or-later

import {createHmac, timingSafeEqual} from 'node:crypto';
import {Config} from '@app/api/Config';
import {
	SOUNDBOARD_URL_KEY_LABEL,
	SOUNDBOARD_URL_PATH_PREFIX,
	SOUNDBOARD_URL_TTL_SECONDS,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

type Claims = {soundId: string; hash: string; userId: string; expiresAtSeconds: number};
export function deriveSoundboardUrlKey(secret: string): Buffer {
	return createHmac('sha256', secret).update(SOUNDBOARD_URL_KEY_LABEL).digest();
}
function signature(c: Claims, secret: string): string {
	return createHmac('sha256', deriveSoundboardUrlKey(secret))
		.update(`v1|${c.soundId}|${c.hash}|${c.userId}|${c.expiresAtSeconds}`)
		.digest('base64url');
}
export function signSoundboardUrl(c: Claims, opts: {secret: string; mediaEndpoint: string}): string {
	return `${opts.mediaEndpoint.replace(/\/$/, '')}${SOUNDBOARD_URL_PATH_PREFIX}/${c.soundId}/${c.hash}.wav?u=${c.userId}&ex=${c.expiresAtSeconds}&hm=${signature(c, opts.secret)}`;
}
export function mintSoundboardUrl({
	soundId,
	hash,
	userId,
	nowMs,
}: {
	soundId: string;
	hash: string;
	userId: string;
	nowMs: number;
}): {url: string; expiresAtMs: number} {
	const expiresAtSeconds = Math.floor(nowMs / 1000) + SOUNDBOARD_URL_TTL_SECONDS;
	return {
		url: signSoundboardUrl(
			{soundId, hash, userId, expiresAtSeconds},
			{secret: Config.mediaProxy.secretKey, mediaEndpoint: Config.endpoints.media},
		),
		expiresAtMs: expiresAtSeconds * 1000,
	};
}
export function verifySoundboardUrl(url: string, opts: {secret: string; nowSeconds: number}): Claims | null {
	try {
		const parsed = new URL(url);
		const path = parsed.pathname.match(/^\/tetatet-soundboard\/([0-9]{1,20})\/([0-9a-f]{64})\.wav$/);
		const params = parsed.searchParams;
		if (!path || [...params.keys()].length !== 3 || [...params.keys()].some((k) => !['u', 'ex', 'hm'].includes(k)))
			return null;
		const userId = params.get('u') ?? '',
			ex = params.get('ex') ?? '',
			hm = params.get('hm') ?? '';
		if (!/^[0-9]{1,20}$/.test(userId) || !/^[0-9]{1,12}$/.test(ex) || !/^[A-Za-z0-9_-]{43}$/.test(hm)) return null;
		const expiresAtSeconds = Number(ex);
		if (expiresAtSeconds < opts.nowSeconds || expiresAtSeconds > opts.nowSeconds + 600) return null;
		const claims = {soundId: path[1], hash: path[2], userId, expiresAtSeconds};
		const expected = Buffer.from(
			createHmac('sha256', deriveSoundboardUrlKey(opts.secret))
				.update(`v1|${claims.soundId}|${claims.hash}|${userId}|${ex}`)
				.digest('base64url'),
		);
		return timingSafeEqual(expected, Buffer.from(hm)) ? claims : null;
	} catch {
		return null;
	}
}
