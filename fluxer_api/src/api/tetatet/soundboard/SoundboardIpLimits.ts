// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {getKVClient} from '@app/api/middleware/ServiceRegistry';
import {RateLimitError} from '@fluxer/errors/src/domains/core/RateLimitError';
import {getSameIpDecisionKey} from '@fluxer/ip_utils/src/IpAddress';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardError} from './SoundboardErrors';
import * as keys from './SoundboardKeys';
export function soundboardIpKey(ip: string | null): string | null {
	return ip ? (getSameIpDecisionKey(ip) ?? ip) : null;
}
function limited(ms: number, limit: number): never {
	throw new RateLimitError({
		retryAfter: Math.max(1, Math.ceil(ms / 1000)),
		retryAfterDecimal: ms / 1000,
		limit,
		resetTime: new Date(Date.now() + ms),
		scope: 'user',
	});
}
export async function checkSoundboardIpLimit(kind: 'upload' | 'mutate' | 'mint', ip: string | null): Promise<void> {
	if (!ip || Config.dev.disableRateLimits) return;
	const options = {
		upload: [keys.ipUploadKey(ip), 20, 600000],
		mutate: [keys.ipMutateKey(ip), 60, 60000],
		mint: [keys.ipMintKey(ip), 120, 60000],
	} as const;
	const [key, limit, window] = options[kind];
	const result = await getKVClient()
		.checkLeakyBucketLimit(key, limit, window, 1)
		.catch(() => {
			throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		});
	if (!result.allowed) limited(result.retryAfterMs, limit);
}
export async function checkDecodeFailures(userId: string, ip: string | null): Promise<void> {
	const kv = getKVClient();
	try {
		for (const key of [keys.decodeFailUserKey(userId), ...(ip ? [keys.decodeFailIpKey(ip)] : [])]) {
			if (Number(await kv.get(key)) >= 5) {
				let ttl = await kv.ttl(key);
				if (ttl === -2) continue;
				if (ttl < 0) {
					await kv.expire(key, 3600);
					ttl = 3600;
				}
				limited(Math.max(1, ttl) * 1000, 5);
			}
		}
	} catch (error) {
		if (error instanceof RateLimitError) throw error;
		throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
	}
}
export async function recordDecodeFailure(userId: string, ip: string | null): Promise<void> {
	const kv = getKVClient();
	try {
		for (const key of [keys.decodeFailUserKey(userId), ...(ip ? [keys.decodeFailIpKey(ip)] : [])]) {
			await kv.incr(key);
			if ((await kv.ttl(key)) < 0) await kv.expire(key, 3600);
		}
	} catch {
		throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
	}
}
