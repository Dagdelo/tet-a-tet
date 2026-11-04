// SPDX-License-Identifier: AGPL-3.0-or-later
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardError} from './SoundboardErrors';
import {quotaLockKey} from './SoundboardKeys';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';

export const personalQuotaScope = (id: bigint | string) => `user:${id}`;
export const guildQuotaScope = (id: bigint | string) => `guild:${id}`;
export const defaultsQuotaScope = (id: bigint | string) => `def:${id}`;
export function parseQuotaScope(scope: string): {kind: 'user' | 'guild' | 'def'; id: bigint} | null {
	const match = /^(user|guild|def):(\d+)$/.exec(scope);
	return match ? {kind: match[1] as 'user' | 'guild' | 'def', id: BigInt(match[2])} : null;
}
export async function countLiveForQuotaScope(scope: string): Promise<number | null> {
	const parsed = parseQuotaScope(scope);
	if (!parsed) return null;
	const rows = await new SoundboardRepository().listByOwner(parsed.kind === 'user' ? 'user' : 'guild', parsed.id);
	return rows.filter((row) => row.state === 'live' && (parsed.kind !== 'def' || row.is_default)).length;
}
export async function reserveQuotaSlot({
	scope,
	limit,
	reservationId,
	nowMs,
}: {
	scope: string;
	limit: number;
	reservationId: string;
	nowMs: number;
}): Promise<'reserved' | 'full'> {
	const {kv} = getSoundboardDeps();
	let result = await kv.reserveQuota(scope, limit, reservationId, nowMs);
	if (result === 'missing') {
		let locked = false;
		for (let i = 0; i < 50; i++) {
			const attempt = await kv.withLock(quotaLockKey(scope), 10, async () => {
				if ((await kv.getQuota(scope)) === null) {
					const count = await countLiveForQuotaScope(scope);
					if (count === null) throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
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
		result = await kv.reserveQuota(scope, limit, reservationId, nowMs);
	}
	if (result !== 'reserved' && result !== 'full') throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
	return result;
}
