// SPDX-License-Identifier: AGPL-3.0-or-later
import {SOUNDBOARD_TRENDING_LIMIT} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import type {TetatetSoundRow} from './SoundboardTables';

export const guildTrendingScope = (guildId: bigint | string) => `g:${guildId}`;
export const dmTrendingScope = (userId: bigint | string) => `dm:${userId}`;
export function trendingScopeForPlay({
	sound,
	senderId,
	guildId,
}: {
	sound: TetatetSoundRow;
	senderId: string;
	guildId: string | null;
}): string | null {
	if (guildId !== null && sound.owner_kind === 'guild' && String(sound.owner_id) === guildId)
		return guildTrendingScope(guildId);
	if (guildId === null && sound.owner_kind === 'user') return dmTrendingScope(senderId);
	return null;
}
export function rankTrending(items: Array<{soundId: string; count: number; lastMs: number}>): typeof items {
	return [...items].sort(
		(a, b) =>
			b.count - a.count ||
			b.lastMs - a.lastMs ||
			(BigInt(a.soundId) > BigInt(b.soundId) ? -1 : Number(BigInt(a.soundId) < BigInt(b.soundId))),
	);
}
export async function listTrendingSounds({
	scope,
	nowMs,
	isPlayable,
	limit = SOUNDBOARD_TRENDING_LIMIT,
}: {
	scope: string;
	nowMs: number;
	isPlayable: (row: TetatetSoundRow) => boolean;
	limit?: number;
}): Promise<Array<TetatetSoundRow>> {
	const items = await getSoundboardDeps().kv.readTrending(scope, nowMs);
	const repo = new SoundboardRepository();
	const rows = await Promise.all(items.map(async (item) => ({item, row: await repo.getSound(BigInt(item.soundId))})));
	const byId = new Map(
		rows.filter(({row}) => row?.state === 'live' && isPlayable(row)).map(({item, row}) => [item.soundId, row!]),
	);
	return rankTrending(items.filter((item) => byId.has(item.soundId)))
		.slice(0, limit)
		.map((item) => byId.get(item.soundId)!);
}
