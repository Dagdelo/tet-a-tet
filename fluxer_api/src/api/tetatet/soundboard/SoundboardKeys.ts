// SPDX-License-Identifier: AGPL-3.0-or-later
import {SOUNDBOARD_TRENDING_WINDOW_BUCKETS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

export const soundboardObjectKey = (hash: string) => `soundboard/objects/${hash}.wav`;
export const soundboardReportEvidenceKey = (reportId: bigint, hash: string) =>
	`reports/${reportId}/soundboard/${hash}.wav`;
export const soundboardTombstoneKey = (soundId: string) => `soundboard/tombstones/${soundId}`;
export const playKey = (senderId: string, playId: string) => `sb:play:${senderId}:${playId}`;
export const quotaCountKey = (scope: string) => `{sb:q:${scope}}:n`;
export const quotaPendingKey = (scope: string) => `{sb:q:${scope}}:p`;
export const quotaVersionKey = (scope: string) => `{sb:q:${scope}}:v`;
export const quotaScopesKey = () => 'sb:q:scopes';
export const quotaReleaseKey = (scope: string, soundId: string) => `{sb:q:${scope}}:r:${soundId}`;
export const guildLifecycleLockKey = (guildId: string) => `sb:guild:lock:${guildId}`;
export const guildPurgingKey = (guildId: string) => `sb:guild:purging:${guildId}`;
export const quotaLockKey = (scope: string) => `sb:q:lock:${scope}`;
export const objectLockKey = (hash: string) => `sb:obj:${hash}`;
export const retentionDoneKey = () => 'sb:retention:done';
export const memberWindowKey = (userId: string) => `{sb:u:${userId}}:m`;
export const channelWindowKey = (channelId: string) => `{sb:c:${channelId}}:ch`;
export const soundLockKey = (soundId: string) => `sb:sound:${soundId}`;
export const deletingKey = () => 'sb:deleting';
export const heardKey = (userId: string, soundId: string) => `sb:heard:${userId}:${soundId}`;
export const decodeFailUserKey = (userId: string) => `sb:decodefail:user:${userId}`;
export const decodeFailIpKey = (ip: string) => `sb:decodefail:ip:${ip}`;
export const ipUploadKey = (ip: string) => `sb:ip:upload:${ip}`;
export const ipMutateKey = (ip: string) => `sb:ip:mutate:${ip}`;
export const ipMintKey = (ip: string) => `sb:ip:mint:${ip}`;
export const soundboardCooldownKey = (channelId: string, userId: string) => `{sb:c:${channelId}}:cd:${userId}`;
export const soundboardPolicyLockKey = (guildId: string) => `sb:policy:${guildId}`;
export const favoriteLockKey = (userId: string, soundId: string) => `sb:fav:${userId}:${soundId}`;
export const pinLockKey = (userId: string) => `sb:pin:${userId}`;
export const blockLockKey = (guildId: string) => `sb:block:${guildId}`;
export const userRevisionKey = (userId: string) => `sb:urev:${userId}`;
export const trendingBucketKey = (scope: string, hour: number) => `{sb:t:${scope}}:${hour}`;
export const trendingLastKey = (scope: string) => `{sb:t:${scope}}:last`;
export const trendingAggregateKey = (scope: string, hour: number) => `{sb:t:${scope}}:agg:${hour}`;
export const trendingWindowKeys = (scope: string, hour: number) => [
	trendingAggregateKey(scope, hour),
	trendingLastKey(scope),
	...Array.from({length: SOUNDBOARD_TRENDING_WINDOW_BUCKETS}, (_, i) => trendingBucketKey(scope, hour - i)),
];
export const externalRecentKey = (guildId: string) => `{sb:x:${guildId}}:recent`;
export const externalByKey = (guildId: string) => `{sb:x:${guildId}}:by`;

export const recentPlaysKey = (userId: string) => `{sb:u:${userId}}:recent`;
