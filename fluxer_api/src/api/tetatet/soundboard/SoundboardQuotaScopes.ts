// SPDX-License-Identifier: AGPL-3.0-or-later
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardError} from './SoundboardErrors';
import {quotaLockKey} from './SoundboardKeys';
import {SoundboardReferenceRepository} from './SoundboardReferenceRepository';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';

export const personalQuotaScope = (id: bigint | string) => `user:${id}`;
export const guildQuotaScope = (id: bigint | string) => `guild:${id}`;
export const defaultsQuotaScope = (id: bigint | string) => `def:${id}`;
export const favoritesQuotaScope = (id: bigint | string) => `fav:${id}`;
export function parseQuotaScope(scope: string): {kind: 'user' | 'guild' | 'def' | 'fav'; id: bigint} | null {
	const match = /^(user|guild|def|fav):(\d+)$/.exec(scope);
	return match ? {kind: match[1] as 'user' | 'guild' | 'def' | 'fav', id: BigInt(match[2])} : null;
}
export async function countLiveForQuotaScope(scope: string): Promise<number | null> {
	const parsed = parseQuotaScope(scope);
	if (!parsed) return null;
	if (parsed.kind === 'fav') return new SoundboardReferenceRepository().countFavorites(parsed.id);
	const rows = await new SoundboardRepository().listByOwner(parsed.kind === 'user' ? 'user' : 'guild', parsed.id);
	return rows.filter((row) => row.state === 'live' && (parsed.kind !== 'def' || row.is_default)).length;
}
export async function reserveQuotaSlot({
	scope,
	limit,
	reservationId,
	nowMs,
	fence,
}: {
	scope: string;
	limit: number;
	reservationId: string;
	nowMs: number;
	fence?: {assertFresh(): void};
}): Promise<'reserved' | 'full'> {
	const {kv} = getSoundboardDeps();
	fence?.assertFresh();
	let result = await kv.reserveQuota(scope, limit, reservationId, nowMs);
	if (result === 'missing') {
		let locked = false;
		for (let i = 0; i < 50; i++) {
			const attempt = await kv.withLock(quotaLockKey(scope), 10, async () => {
				if ((await kv.getQuota(scope)) === null) {
					const count = await countLiveForQuotaScope(scope);
					if (count === null) throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
					fence?.assertFresh();
					await kv.seedQuota(scope, count);
				}
			});
			if (attempt.locked) {
				locked = true;
				break;
			}
			if (i < 49) await new Promise((resolve) => setTimeout(resolve, 20));
		}
		if (!locked) throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		fence?.assertFresh();
		result = await kv.reserveQuota(scope, limit, reservationId, nowMs);
	}
	if (result !== 'reserved' && result !== 'full') throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
	return result;
}
