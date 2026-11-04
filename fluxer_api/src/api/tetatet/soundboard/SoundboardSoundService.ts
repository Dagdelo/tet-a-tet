// SPDX-License-Identifier: AGPL-3.0-or-later
import {createHash, randomUUID} from 'node:crypto';
import {createUserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {Logger} from '@app/api/Logger';
import {getStorageService, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {assertAccountNotLimited} from '@app/api/user/AccountLimit';
import {
	SOUNDBOARD_DURATION_TOLERANCE_MS,
	SOUNDBOARD_MAX_AUDIO_BYTES,
	SOUNDBOARD_MAX_PERSONAL_SOUNDS,
	SOUNDBOARD_RETENTION_DAYS,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {generateSnowflake} from '@fluxer/snowflake/src/Snowflake';
import {SoundboardError} from './SoundboardErrors';
import {assertSoundboardEnabled} from './SoundboardFlag';
import {checkDecodeFailures, checkSoundboardIpLimit, recordDecodeFailure} from './SoundboardIpLimits';
import * as keys from './SoundboardKeys';
import {defaultsQuotaScope, guildQuotaScope, personalQuotaScope, reserveQuotaSlot} from './SoundboardQuotaScopes';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import type {TetatetSoundRow} from './SoundboardTables';
import {parseStrictPcmWav} from './SoundboardWav';

const repository = new SoundboardRepository();
const unavailable = () => new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
const unknown = () => new SoundboardError(SoundboardErrorCodes.UNKNOWN_SOUND, 404);
export async function retryLock<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
	for (let i = 0; i < 50; i++) {
		const result = await getSoundboardDeps().kv.withLock(key, ttl, fn);
		if (result.locked) return result.value;
		if (i < 49) await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw unavailable();
}
async function assertEnabledForUserId(userId: bigint): Promise<void> {
	const user = await getUserRepository().findUnique(createUserID(userId));
	if (!user) throw new SoundboardError(SoundboardErrorCodes.DISABLED, 404);
	assertSoundboardEnabled(user);
}
export async function listPersonal(userId: bigint): Promise<Array<TetatetSoundRow>> {
	await assertEnabledForUserId(userId);
	const entries = await repository.listByOwner('user', userId);
	const rows = await Promise.all(
		entries.filter((entry) => entry.state === 'live').map((entry) => repository.getSound(entry.sound_id)),
	);
	return rows
		.filter((row): row is TetatetSoundRow => row !== null && row.state === 'live')
		.sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
}
export async function createSoundForOwner({
	user,
	ipKey,
	name,
	emoji,
	base64,
	owner,
	quota: quotaSpec,
	ipBucketChecked = false,
}: {
	user: User;
	ipKey: string | null;
	name: string;
	emoji?: string | null;
	base64: string;
	owner: {kind: 'user' | 'guild'; id: bigint};
	quota: {scope: string; limit: number};
	ipBucketChecked?: boolean;
}): Promise<TetatetSoundRow> {
	assertSoundboardEnabled(user);
	assertAccountNotLimited(user);
	if (!ipBucketChecked) await checkSoundboardIpLimit('upload', ipKey);
	await checkDecodeFailures(user.id.toString(), ipKey);
	const bytes = Buffer.from(base64, 'base64');
	if (!bytes.length || bytes.length > SOUNDBOARD_MAX_AUDIO_BYTES)
		throw new SoundboardError(SoundboardErrorCodes.INVALID_AUDIO, 400, {reason: 'size'});
	const wav = parseStrictPcmWav(bytes);
	if (!wav.ok) {
		await recordDecodeFailure(user.id.toString(), ipKey);
		throw new SoundboardError(SoundboardErrorCodes.INVALID_AUDIO, 400, {reason: wav.reason});
	}
	const deps = getSoundboardDeps();
	const duration = await deps.probe(base64);
	if (
		duration === null ||
		!Number.isFinite(duration) ||
		Math.abs(duration * 1000 - wav.durationMs) > SOUNDBOARD_DURATION_TOLERANCE_MS
	) {
		await recordDecodeFailure(user.id.toString(), ipKey);
		throw new SoundboardError(SoundboardErrorCodes.INVALID_AUDIO, 400, {reason: 'decode'});
	}
	const hash = createHash('sha256').update(bytes).digest('hex');
	const scope = quotaSpec.scope;
	const reservation = randomUUID();
	const quota = await reserveQuotaSlot({scope, limit: quotaSpec.limit, reservationId: reservation, nowMs: deps.now()});
	if (quota === 'full') throw new SoundboardError(SoundboardErrorCodes.MAX_SOUNDS, 400, {max: quotaSpec.limit});
	const id = generateSnowflake();
	const now = new Date(deps.now());
	let inserted = false;
	let refCreated = false;
	const row: TetatetSoundRow = {
		sound_id: id,
		owner_kind: owner.kind,
		owner_id: owner.id,
		creator_id: user.id,
		name,
		emoji: emoji ?? null,
		hash,
		size_bytes: bytes.length,
		duration_ms: wav.durationMs,
		sample_rate: wav.sampleRate,
		is_default: false,
		state: 'live',
		created_at: now,
		updated_at: now,
		deleted_at: null,
		retain_until: null,
	};
	try {
		await retryLock(keys.objectLockKey(hash), 30, async () => {
			await repository.upsertObjectRef({hash, sound_id: id, retain_until: null, pending_since: now});
			refCreated = true;
			await getStorageService().uploadObject({
				bucket: Config.s3.buckets.cdn,
				key: keys.soundboardObjectKey(hash),
				body: bytes,
				contentType: 'audio/wav',
			});
			if (owner.kind === 'guild') {
				await withGuildLifecycleLock(owner.id, async () => {
					if (await deps.kv.isGuildPurging(String(owner.id)))
						throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_GUILD, 404);
					await repository.insertSound(row);
					inserted = true;
				});
			} else {
				await repository.insertSound(row);
				inserted = true;
			}
			await repository.upsertObjectRef({hash, sound_id: id, retain_until: null, pending_since: null});
		});
	} catch (error) {
		if (!inserted && refCreated) await repository.deleteObjectRef(hash, id).catch(() => {});
		if (!inserted) {
			await deps.kv.releaseQuota(scope, reservation);
			throw error instanceof SoundboardError ? error : unavailable();
		}
		// The sound row is committed, so report success; the sweep repairs a stale pending reference.
		Logger.error({error, soundId: String(id)}, 'Soundboard upload cleanup failed after insert');
	} finally {
		if (inserted)
			await deps.kv
				.commitQuota(scope, reservation)
				.catch((error) => Logger.error({error}, 'Soundboard quota commit failed'));
	}
	return row;
}
export async function upload(input: {
	user: User;
	ipKey: string | null;
	name: string;
	emoji?: string | null;
	base64: string;
}): Promise<TetatetSoundRow> {
	return createSoundForOwner({
		...input,
		owner: {kind: 'user', id: input.user.id},
		quota: {scope: personalQuotaScope(input.user.id), limit: SOUNDBOARD_MAX_PERSONAL_SOUNDS},
	});
}
export async function withSoundLock<T>(soundId: bigint, fn: (row: TetatetSoundRow | null) => Promise<T>): Promise<T> {
	const result = await getSoundboardDeps().kv.withLock(keys.soundLockKey(String(soundId)), 30, async () =>
		fn(await repository.getSound(soundId)),
	);
	if (!result.locked) throw new SoundboardError(SoundboardErrorCodes.SOUND_BUSY, 409);
	return result.value;
}
export const withGuildLifecycleLock = <T>(guildId: bigint, fn: () => Promise<T>) =>
	retryLock(keys.guildLifecycleLockKey(String(guildId)), 10, fn);
export function quotaScopesForSound(row: TetatetSoundRow): Array<string> {
	if (row.owner_kind === 'user') return [personalQuotaScope(row.owner_id)];
	return [guildQuotaScope(row.owner_id), ...(row.is_default ? [defaultsQuotaScope(row.owner_id)] : [])];
}
// Each release carries a per-sound marker, so replaying a half-finished deletion never decrements a scope twice.
export async function releaseSoundQuotas(row: TetatetSoundRow): Promise<void> {
	const deps = getSoundboardDeps();
	for (const scope of quotaScopesForSound(row)) await deps.kv.releaseQuotaOnce(scope, String(row.sound_id));
}
export async function markDeleting(row: TetatetSoundRow): Promise<void> {
	if (row.state === 'deleting') return;
	const deps = getSoundboardDeps();
	await deps.kv.markDeleting(String(row.sound_id), deps.now());
	await repository.updateSound({...row, state: 'deleting', updated_at: new Date(deps.now())});
}
export async function beginDelete(row: TetatetSoundRow): Promise<void> {
	await markDeleting(row);
	await releaseSoundQuotas(row);
}
export async function update({
	userId,
	ipKey,
	soundId,
	name,
	emoji,
}: {
	userId: bigint;
	ipKey: string | null;
	soundId: bigint;
	name?: string;
	emoji?: string | null;
}): Promise<TetatetSoundRow> {
	await checkSoundboardIpLimit('mutate', ipKey);
	await assertEnabledForUserId(userId);
	const deps = getSoundboardDeps();
	return withSoundLock(soundId, async (row) => {
		if (row?.owner_kind !== 'user' || row.owner_id !== userId || row.state !== 'live') throw unknown();
		const next = {
			...row,
			...(name !== undefined ? {name} : {}),
			...(emoji !== undefined ? {emoji} : {}),
			updated_at: new Date(deps.now()),
		};
		await repository.updateSound(next);
		return next;
	});
}
export async function finishDelete(soundId: bigint): Promise<void> {
	const deps = getSoundboardDeps();
	const row = await repository.getSound(soundId);
	if (row?.state !== 'deleting') return;
	await getStorageService().uploadObject({
		bucket: Config.s3.buckets.cdn,
		key: keys.soundboardTombstoneKey(String(soundId)),
		body: new Uint8Array(),
	});
	const refs = await repository.listObjectRefs(row.hash);
	const shared = refs.some(
		(ref) => ref.sound_id !== soundId && ref.retain_until === null && ref.pending_since === null,
	);
	await deps.evict({sound_ids: [String(soundId)], hashes: shared ? [] : [row.hash]});
	const now = new Date(deps.now());
	const retain = new Date(now.getTime() + SOUNDBOARD_RETENTION_DAYS * 86400000);
	await repository.updateSound({...row, state: 'deleted', deleted_at: now, updated_at: now, retain_until: retain});
	await repository.upsertObjectRef({hash: row.hash, sound_id: soundId, retain_until: retain, pending_since: null});
	await repository.upsertRetention({
		day: retain.toISOString().slice(0, 10),
		sound_id: soundId,
		hash: row.hash,
		retain_until: retain,
	});
	await deps.kv.clearDeleting(String(soundId));
}
export async function deleteSound({
	userId,
	ipKey,
	soundId,
}: {
	userId: bigint;
	ipKey: string | null;
	soundId: bigint;
}): Promise<void> {
	await checkSoundboardIpLimit('mutate', ipKey);
	await assertEnabledForUserId(userId);
	await withSoundLock(soundId, async (row) => {
		if (row?.owner_kind !== 'user' || row.owner_id !== userId) throw unknown();
		if (row.state === 'deleted') return;
		await beginDelete(row);
		await finishDelete(soundId);
	});
}
