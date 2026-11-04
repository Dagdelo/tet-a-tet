// SPDX-License-Identifier: AGPL-3.0-or-later

export const soundboardObjectKey = (hash: string) => `soundboard/objects/${hash}.wav`;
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
