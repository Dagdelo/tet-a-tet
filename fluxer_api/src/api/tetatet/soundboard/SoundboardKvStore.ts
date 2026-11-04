// SPDX-License-Identifier: AGPL-3.0-or-later

import {randomUUID} from 'node:crypto';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {IKVProvider} from '@pkgs/kv_client/src/IKVProvider';
import {runSlotBatches, splitIntoSlotBatches} from '@pkgs/kv_client/src/KVHashSlots';
import {SoundboardError} from './SoundboardErrors';
import * as keys from './SoundboardKeys';

type WindowResult = {allowed: true} | {allowed: false; retryAfterMs: number};
type GuildWindowResult =
	| {allowed: true}
	| {allowed: false; retryAfterMs: number; limit: number; reasons: Array<'cooldown' | 'channel'>};
export interface SoundboardKvStore {
	checkGuildChannelWindows(
		channelId: string,
		senderId: string,
		entryId: string,
		nowMs: number,
		opts: {limit: number; cooldownMs: number},
	): Promise<GuildWindowResult>;
	removeGuildChannelEntries(channelId: string, senderId: string, entryId: string): Promise<void>;
	claimPlay(
		senderId: string,
		playId: string,
	): Promise<{state: 'claimed'} | {state: 'pending'} | {state: 'accepted'; body: string}>;
	storeAcceptedPlay(senderId: string, playId: string, body: string): Promise<void>;
	releasePlay(senderId: string, playId: string): Promise<void>;
	reserveQuota(
		scope: string,
		limit: number,
		reservationId: string,
		nowMs: number,
	): Promise<'reserved' | 'full' | 'missing'>;
	commitQuota(scope: string, reservationId: string): Promise<void>;
	releaseQuota(scope: string, reservationId: string | null): Promise<void>;
	releaseQuotaOnce(scope: string, soundId: string): Promise<void>;
	clearQuotaRelease(scope: string, soundId: string): Promise<void>;
	markGuildPurging(guildId: string): Promise<void>;
	isGuildPurging(guildId: string): Promise<boolean>;
	seedQuota(scope: string, count: number): Promise<void>;
	getQuota(scope: string): Promise<number | null>;
	getQuotaVersion(scope: string): Promise<number>;
	reconcileQuota(
		scope: string,
		liveCount: number,
		expectedVersion: number,
		nowMs: number,
		staleMs: number,
	): Promise<'set' | 'busy' | 'changed'>;
	listQuotaScopes(): Promise<Array<string>>;
	checkMemberWindow(userId: string, playId: string, nowMs: number, limit: number): Promise<WindowResult>;
	removeMemberEntry(userId: string, playId: string): Promise<void>;
	checkChannelWindow(channelId: string, entryId: string, nowMs: number, limit: number): Promise<WindowResult>;
	removeChannelEntry(channelId: string, entryId: string): Promise<void>;
	writeReceipts(userIds: Array<string>, soundId: string): Promise<void>;
	getRetentionDone(): Promise<string | null>;
	setRetentionDone(day: string): Promise<void>;
	markDeleting(soundId: string, nowMs: number): Promise<void>;
	clearDeleting(soundId: string): Promise<void>;
	listDeletingBefore(cutoffMs: number): Promise<Array<string>>;
	withLock<T>(
		key: string,
		ttlSeconds: number,
		fn: () => Promise<T>,
	): Promise<{locked: false} | {locked: true; value: T}>;
}
type ScriptProvider = IKVProvider & {
	evalScript(command: string, script: string, keyCount: number, ...args: Array<string | number>): Promise<unknown>;
};
const GUILD_PURGING_TTL_SECONDS = 7 * 86400;
const RESERVE = `if redis.call('EXISTS',KEYS[1]) == 0 then return -1 end
if tonumber(redis.call('GET',KEYS[1])) >= tonumber(ARGV[1]) then return -2 end
local n=redis.call('INCR',KEYS[1]); redis.call('INCR',KEYS[3]); redis.call('ZADD',KEYS[2],ARGV[3],ARGV[2]); return n`;
const COMMIT = `redis.call('ZREM',KEYS[2],ARGV[1]); redis.call('INCR',KEYS[3]); return 1`;
const RELEASE = `if redis.call('EXISTS',KEYS[1]) == 0 then return -1 end
local n=tonumber(redis.call('GET',KEYS[1])); if n > 0 then redis.call('DECR',KEYS[1]) end
redis.call('INCR',KEYS[3]); if ARGV[1] ~= '' then redis.call('ZREM',KEYS[2],ARGV[1]) end; return 1`;
const RELEASE_ONCE = `if redis.call('EXISTS',KEYS[4]) == 1 then return 0 end
redis.call('SET',KEYS[4],'1')
if redis.call('EXISTS',KEYS[1]) == 1 then
 local n=tonumber(redis.call('GET',KEYS[1])); if n > 0 then redis.call('DECR',KEYS[1]) end; redis.call('INCR',KEYS[3])
end
return 1`;
const RECONCILE = `local v=tonumber(redis.call('GET',KEYS[3]) or '0'); if v ~= tonumber(ARGV[2]) then return 2 end
redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf','(' .. (tonumber(ARGV[3])-tonumber(ARGV[4])))
if redis.call('ZCARD',KEYS[2]) > 0 then return 1 end
redis.call('SET',KEYS[1],ARGV[1]); return 0`;
const WINDOW = `redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',tonumber(ARGV[1])-60000)
if redis.call('ZCARD',KEYS[1]) >= tonumber(ARGV[2]) then local oldest=redis.call('ZRANGE',KEYS[1],0,0,'WITHSCORES'); return tonumber(oldest[2])+60000-tonumber(ARGV[1]) end
redis.call('ZADD',KEYS[1],ARGV[1],ARGV[3]); redis.call('PEXPIRE',KEYS[1],60000); return 0`;
const GUILD_WINDOW = `local now=tonumber(ARGV[1]); local window=tonumber(ARGV[2]); local limit=math.min(tonumber(ARGV[3]),30); local cooldown=tonumber(ARGV[4])
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-window)
local cd=0; local ch=0
if cooldown > 0 then local x=tonumber(redis.call('HGET',KEYS[2],'x')); if x and x > now then cd=x-now end end
if redis.call('ZCARD',KEYS[1]) >= limit then local oldest=redis.call('ZRANGE',KEYS[1],0,0,'WITHSCORES'); ch=tonumber(oldest[2])+window-now end
if cd > 0 or ch > 0 then
 local retry=cd; local failedLimit=1; if ch > cd then retry=ch; failedLimit=limit end
 return {retry,failedLimit,cd > 0 and 1 or 0,ch > 0 and 1 or 0}
end
redis.call('ZADD',KEYS[1],now,ARGV[5]); redis.call('PEXPIRE',KEYS[1],window)
if cooldown > 0 then redis.call('DEL',KEYS[2]); redis.call('HSET',KEYS[2],'e',ARGV[5],'x',now+cooldown); redis.call('PEXPIRE',KEYS[2],cooldown) end
return {0,0,0,0}`;
const REMOVE_GUILD_WINDOW = `redis.call('ZREM',KEYS[1],ARGV[1]); if redis.call('HGET',KEYS[2],'e') == ARGV[1] then redis.call('DEL',KEYS[2]) end; return 1`;
const DELETING_BEFORE = `return redis.call('ZRANGEBYSCORE',KEYS[1],'-inf','(' .. ARGV[1])`;
export class RedisSoundboardKvStore implements SoundboardKvStore {
	constructor(private readonly kv: IKVProvider) {}
	private async guard<T>(fn: () => Promise<T>): Promise<T> {
		try {
			return await fn();
		} catch {
			throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		}
	}
	private script(name: string, script: string, ks: Array<string>, ...args: Array<string | number>): Promise<unknown> {
		return (this.kv as ScriptProvider).evalScript(name, script, ks.length, ...ks, ...args);
	}
	private quotaKeys(scope: string): Array<string> {
		return [keys.quotaCountKey(scope), keys.quotaPendingKey(scope), keys.quotaVersionKey(scope)];
	}
	async claimPlay(senderId: string, playId: string) {
		return this.guard(async () => {
			const key = keys.playKey(senderId, playId);
			for (;;) {
				if (await this.kv.set(key, 'pending', 'EX', 60, 'NX')) return {state: 'claimed'} as const;
				const value = await this.kv.get(key);
				if (value === 'pending') return {state: 'pending'} as const;
				if (value !== null) return {state: 'accepted', body: value} as const;
			}
		});
	}
	async storeAcceptedPlay(senderId: string, playId: string, body: string) {
		await this.guard(() => this.kv.setex(keys.playKey(senderId, playId), 60, body));
	}
	async releasePlay(senderId: string, playId: string) {
		await this.guard(() => this.kv.del(keys.playKey(senderId, playId)));
	}
	async reserveQuota(scope: string, limit: number, reservationId: string, nowMs: number) {
		return this.guard(async () => {
			const r = Number(
				await this.script('soundboardReserve', RESERVE, this.quotaKeys(scope), limit, reservationId, nowMs),
			);
			if (r === -1) return 'missing' as const;
			if (r === -2) return 'full' as const;
			return 'reserved' as const;
		});
	}
	async commitQuota(scope: string, reservationId: string) {
		await this.guard(() => this.script('soundboardCommit', COMMIT, this.quotaKeys(scope), reservationId));
	}
	async releaseQuota(scope: string, reservationId: string | null) {
		await this.guard(() => this.script('soundboardRelease', RELEASE, this.quotaKeys(scope), reservationId ?? ''));
	}
	async releaseQuotaOnce(scope: string, soundId: string) {
		await this.guard(() =>
			this.script('soundboardReleaseOnce', RELEASE_ONCE, [
				...this.quotaKeys(scope),
				keys.quotaReleaseKey(scope, soundId),
			]),
		);
	}
	async clearQuotaRelease(scope: string, soundId: string) {
		await this.guard(() => this.kv.del(keys.quotaReleaseKey(scope, soundId)));
	}
	async markGuildPurging(guildId: string) {
		await this.guard(() => this.kv.setex(keys.guildPurgingKey(guildId), GUILD_PURGING_TTL_SECONDS, '1'));
	}
	async isGuildPurging(guildId: string) {
		return this.guard(async () => (await this.kv.get(keys.guildPurgingKey(guildId))) !== null);
	}
	async seedQuota(scope: string, count: number) {
		await this.guard(async () => {
			await this.kv.sadd(keys.quotaScopesKey(), scope);
			await this.kv.setnx(keys.quotaCountKey(scope), String(count));
		});
	}
	async getQuota(scope: string) {
		return this.guard(async () => {
			const n = await this.kv.get(keys.quotaCountKey(scope));
			return n === null ? null : Number(n);
		});
	}
	async getQuotaVersion(scope: string) {
		return this.guard(async () => Number((await this.kv.get(keys.quotaVersionKey(scope))) ?? 0));
	}
	async reconcileQuota(scope: string, liveCount: number, expectedVersion: number, nowMs: number, staleMs: number) {
		return this.guard(async () => {
			const r = Number(
				await this.script(
					'soundboardReconcile',
					RECONCILE,
					this.quotaKeys(scope),
					liveCount,
					expectedVersion,
					nowMs,
					staleMs,
				),
			);
			if (r === 2) return 'changed' as const;
			if (r === 1) return 'busy' as const;
			return 'set' as const;
		});
	}
	async listQuotaScopes() {
		return this.guard(() => this.kv.smembers(keys.quotaScopesKey()));
	}
	private async window(key: string, entry: string, now: number, limit: number): Promise<WindowResult> {
		return this.guard(async () => {
			const r = Number(await this.script('soundboardWindow', WINDOW, [key], now, limit, entry));
			return r === 0 ? {allowed: true} : {allowed: false, retryAfterMs: r};
		});
	}
	checkMemberWindow(userId: string, playId: string, nowMs: number, limit: number) {
		return this.window(keys.memberWindowKey(userId), playId, nowMs, limit);
	}
	async removeMemberEntry(userId: string, playId: string) {
		await this.guard(() => this.kv.zrem(keys.memberWindowKey(userId), playId));
	}
	checkChannelWindow(channelId: string, entryId: string, nowMs: number, limit: number) {
		return this.window(keys.channelWindowKey(channelId), entryId, nowMs, limit);
	}
	async removeChannelEntry(channelId: string, entryId: string) {
		await this.guard(() => this.kv.zrem(keys.channelWindowKey(channelId), entryId));
	}
	async checkGuildChannelWindows(
		channelId: string,
		senderId: string,
		entryId: string,
		nowMs: number,
		opts: {limit: number; cooldownMs: number},
	): Promise<GuildWindowResult> {
		return this.guard(async () => {
			const [retry, limit, cooldown, channel] = (
				(await this.script(
					'soundboardGuildWindow',
					GUILD_WINDOW,
					[keys.channelWindowKey(channelId), keys.soundboardCooldownKey(channelId, senderId)],
					nowMs,
					60000,
					opts.limit,
					opts.cooldownMs,
					entryId,
				)) as Array<number>
			).map(Number);
			if (retry === 0) return {allowed: true};
			const reasons: Array<'cooldown' | 'channel'> = [];
			if (cooldown) reasons.push('cooldown');
			if (channel) reasons.push('channel');
			return {allowed: false, retryAfterMs: retry, limit, reasons};
		});
	}
	async removeGuildChannelEntries(channelId: string, senderId: string, entryId: string): Promise<void> {
		await this.guard(() =>
			this.script(
				'soundboardRemoveGuildWindow',
				REMOVE_GUILD_WINDOW,
				[keys.channelWindowKey(channelId), keys.soundboardCooldownKey(channelId, senderId)],
				entryId,
			),
		);
	}
	async writeReceipts(userIds: Array<string>, soundId: string) {
		await this.guard(async () => {
			const receiptKeys = userIds.map((id) => keys.heardKey(id, soundId));
			const batches = splitIntoSlotBatches(receiptKeys, (key) => key, this.kv.isClustered());
			await runSlotBatches(batches, async (batch) => {
				const pipeline = this.kv.pipeline();
				for (const key of batch) pipeline.setex(key, 2592000, '1');
				const results = await pipeline.exec();
				if (results.some(([error]) => error)) throw new Error('receipt write failed');
			});
		});
	}
	getRetentionDone() {
		return this.guard(() => this.kv.get(keys.retentionDoneKey()));
	}
	async setRetentionDone(day: string) {
		await this.guard(() => this.kv.set(keys.retentionDoneKey(), day));
	}
	async markDeleting(soundId: string, nowMs: number) {
		await this.guard(() => this.kv.zadd(keys.deletingKey(), nowMs, soundId));
	}
	async clearDeleting(soundId: string) {
		await this.guard(() => this.kv.zrem(keys.deletingKey(), soundId));
	}
	listDeletingBefore(cutoffMs: number) {
		return this.guard(
			async () =>
				(await this.script(
					'soundboardDeletingBefore',
					DELETING_BEFORE,
					[keys.deletingKey()],
					cutoffMs,
				)) as Array<string>,
		);
	}
	async withLock<T>(
		key: string,
		ttlSeconds: number,
		fn: () => Promise<T>,
	): Promise<{locked: false} | {locked: true; value: T}> {
		const token = randomUUID();
		if (!(await this.guard(() => this.kv.acquireLock(key, token, ttlSeconds)))) return {locked: false};
		try {
			return {locked: true, value: await fn()};
		} finally {
			await this.guard(() => this.kv.releaseLock(key, token));
		}
	}
}
