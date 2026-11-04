// SPDX-License-Identifier: AGPL-3.0-or-later

import {Config} from '@app/api/Config';
import {Logger} from '@app/api/Logger';
import {
	objectLockKey,
	soundboardObjectKey,
	soundboardTombstoneKey,
	soundLockKey,
} from '@app/api/tetatet/soundboard/SoundboardKeys';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {getSoundboardDeps} from '@app/api/tetatet/soundboard/SoundboardServices';
import {
	finishDelete,
	quotaScopesForSound,
	releaseSoundQuotas,
} from '@app/api/tetatet/soundboard/SoundboardSoundService';
import type {TetatetSoundObjectRefRow} from '@app/api/tetatet/soundboard/SoundboardTables';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import type {WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

export const SOUNDBOARD_RETENTION_FIRST_DAY = '2026-11-01';
const DAY = 86_400_000;
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
const protects = (ref: TetatetSoundObjectRefRow, now: number) =>
	ref.pending_since
		? ref.pending_since.getTime() >= now - DAY
		: ref.retain_until === null || ref.retain_until.getTime() > now;

async function repairPendingRefs(repo: SoundboardRepository, refs: Array<TetatetSoundObjectRefRow>, now: number) {
	const remaining: Array<TetatetSoundObjectRefRow> = [];
	for (const ref of refs) {
		if (!ref.pending_since || ref.pending_since.getTime() >= now - DAY) {
			remaining.push(ref);
			continue;
		}
		const sound = await repo.getSound(ref.sound_id);
		if (!sound) {
			await repo.deleteObjectRef(ref.hash, ref.sound_id);
		} else if (sound.state === 'live') {
			const repaired = {...ref, pending_since: null, retain_until: null};
			await repo.upsertObjectRef(repaired);
			remaining.push(repaired);
		} else {
			// Keep a deletion in progress protected until its retention records are repaired.
			remaining.push({...ref, pending_since: null, retain_until: null});
		}
	}
	return remaining;
}

export async function runSweepSoundboardObjects(
	now = new Date(),
	firstDay = SOUNDBOARD_RETENTION_FIRST_DAY,
): Promise<void> {
	const {storageService: storage} = getWorkerDependencies();
	const {kv} = getSoundboardDeps();
	const repo = new SoundboardRepository();
	const bucket = Config.s3.buckets.cdn;
	const time = now.getTime();
	const counts = {deletions: 0, retained: 0, orphans: 0, errors: 0};
	for (const id of await kv.listDeletingBefore(time - 600_000)) {
		try {
			const result = await kv.withLock(soundLockKey(id), 30, async () => {
				const sound = await repo.getSound(BigInt(id));
				if (!sound || sound.state === 'live') {
					await kv.clearDeleting(id);
				} else if (sound.state === 'deleted') {
					if (!sound.retain_until) throw new Error('Deleted sound has no retention deadline');
					await repo.upsertObjectRef({
						hash: sound.hash,
						sound_id: sound.sound_id,
						retain_until: sound.retain_until,
						pending_since: null,
					});
					await repo.upsertRetention({
						day: sound.retain_until.toISOString().slice(0, 10),
						sound_id: sound.sound_id,
						hash: sound.hash,
						retain_until: sound.retain_until,
					});
					const day = sound.retain_until.toISOString().slice(0, 10);
					const marker = await kv.getRetentionDone();
					if (marker && marker >= day) {
						await kv.setRetentionDone(new Date(Date.parse(`${day}T00:00:00Z`) - DAY).toISOString().slice(0, 10));
					}
					await kv.clearDeleting(id);
				} else if (sound.state === 'deleting') {
					await releaseSoundQuotas(sound);
					await finishDelete(sound.sound_id);
				}
			});
			if (result.locked) counts.deletions++;
		} catch (err) {
			counts.errors++;
			Logger.error({err, soundId: id}, 'Soundboard stuck deletion failed');
		}
	}
	const today = now.toISOString().slice(0, 10);
	const marker = await kv.getRetentionDone();
	let advance = true;
	for (let day = marker ? nextDay(marker) : firstDay; day <= today; day = nextDay(day)) {
		let failed = false;
		try {
			for (const row of await repo.listRetention(day)) {
				if (row.retain_until.getTime() > time) continue;
				try {
					const sound = await repo.getSound(row.sound_id);
					if (sound) {
						for (const scope of quotaScopesForSound(sound)) await kv.clearQuotaRelease(scope, String(row.sound_id));
					}
					await repo.deleteObjectRef(row.hash, row.sound_id);
					if (sound) await repo.deleteSoundRows(row.sound_id, sound.owner_kind, sound.owner_id);
					await storage.deleteObject(bucket, soundboardTombstoneKey(String(row.sound_id)));
					const result = await kv.withLock(objectLockKey(row.hash), 30, async () => {
						const refs = await repairPendingRefs(repo, await repo.listObjectRefs(row.hash), time);
						if (!refs.some((ref) => protects(ref, time)))
							await storage.deleteObject(bucket, soundboardObjectKey(row.hash));
					});
					if (!result.locked) throw new Error('Soundboard object lock unavailable');
					await repo.deleteRetention(day, row.sound_id);
					counts.retained++;
				} catch (err) {
					failed = true;
					counts.errors++;
					Logger.error({err, soundId: String(row.sound_id), day}, 'Soundboard retention purge failed');
				}
			}
		} catch (err) {
			failed = true;
			counts.errors++;
			Logger.error({err, day}, 'Soundboard retention listing failed');
		}
		if (failed) advance = false;
		if (advance && day < today) await kv.setRetentionDone(day);
	}
	for (const object of await storage.listObjects({bucket, prefix: 'soundboard/objects/', maxObjects: 10_000})) {
		if (!object.lastModified || object.lastModified.getTime() >= time - DAY) continue;
		const match = /^soundboard\/objects\/([0-9a-f]{64})\.wav$/.exec(object.key);
		if (!match) continue;
		const hash = match[1];
		try {
			await kv.withLock(objectLockKey(hash), 30, async () => {
				const currentRefs = await repairPendingRefs(repo, await repo.listObjectRefs(hash), time);
				const metadata = await storage.getObjectMetadata(bucket, object.key);
				if (currentRefs.length === 0 && metadata?.lastModified && metadata.lastModified.getTime() < time - DAY) {
					await storage.deleteObject(bucket, object.key);
					counts.orphans++;
				}
			});
		} catch (err) {
			counts.errors++;
			Logger.error({err, hash}, 'Soundboard orphan sweep failed');
		}
	}
	Logger.info(counts, 'Soundboard object sweep completed');
}
const sweep: WorkerTaskHandler = async () => {
	await runSweepSoundboardObjects();
};
export default sweep;
