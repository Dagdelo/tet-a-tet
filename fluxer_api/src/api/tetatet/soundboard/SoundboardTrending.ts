// SPDX-License-Identifier: AGPL-3.0-or-later

export const guildTrendingScope = (guildId: bigint | string) => `g:${guildId}`;
export const dmTrendingScope = (userId: bigint | string) => `dm:${userId}`;
export function trendingScopeForPlay({senderId, guildId}: {senderId: string; guildId: string | null}): string {
	return guildId === null ? dmTrendingScope(senderId) : guildTrendingScope(guildId);
}
export function rankTrending(items: Array<{soundId: string; count: number; lastMs: number}>): typeof items {
	return [...items].sort(
		(a, b) =>
			b.count - a.count ||
			b.lastMs - a.lastMs ||
			(BigInt(a.soundId) > BigInt(b.soundId) ? -1 : Number(BigInt(a.soundId) < BigInt(b.soundId))),
	);
}
