// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {MockStorageService} from '@app/api/test/mocks/MockStorageService';
import {objectLockKey, soundboardObjectKey} from '@app/api/tetatet/soundboard/SoundboardKeys';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {setSoundboardDepsForTesting} from '@app/api/tetatet/soundboard/SoundboardServices';
import type {TetatetSoundObjectRefRow, TetatetSoundRetentionRow} from '@app/api/tetatet/soundboard/SoundboardTables';
import {InMemorySoundboardKvStore} from '@app/api/tetatet/soundboard/testing/InMemorySoundboardKvStore';
import {runSweepSoundboardObjects} from '@app/api/worker/tasks/tetatet/SweepSoundboardObjects';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {afterEach, describe, expect, it, vi} from 'vitest';

const day = 86_400_000;
afterEach(() => {
	vi.restoreAllMocks();
	setSoundboardDepsForTesting(null);
	clearWorkerDependencies();
});
describe('soundboard object sweep', () => {
	it('checks age and the object lock before removing an orphan', async () => {
		const now = Date.parse('2026-12-01T12:00:00Z');
		const kv = new InMemorySoundboardKvStore(() => now);
		const storage = new MockStorageService();
		setSoundboardDepsForTesting({kv});
		setWorkerDependenciesForTest({storageService: storage});
		vi.spyOn(SoundboardRepository.prototype, 'listRetention').mockResolvedValue([]);
		vi.spyOn(SoundboardRepository.prototype, 'listObjectRefs').mockResolvedValue([]);
		const hash = 'a'.repeat(64);
		const key = soundboardObjectKey(hash);
		await storage.uploadObject({bucket: Config.s3.buckets.cdn, key, body: new Uint8Array([1])});
		const list = vi
			.spyOn(storage, 'listObjects')
			.mockResolvedValue([{key, lastModified: new Date(now - 23 * 3_600_000)}]);
		const head = vi
			.spyOn(storage, 'getObjectMetadata')
			.mockResolvedValue({contentLength: 1, contentType: 'audio/wav', lastModified: new Date(now - 25 * 3_600_000)});
		await runSweepSoundboardObjects(new Date(now), '2026-12-01');
		expect(storage.deleteObjectSpy).not.toHaveBeenCalled();
		list.mockResolvedValue([{key, lastModified: new Date(now - 25 * 3_600_000)}]);
		await kv.withLock(objectLockKey(hash), 30, async () => {
			await runSweepSoundboardObjects(new Date(now), '2026-12-01');
		});
		expect(head).not.toHaveBeenCalled();
		await runSweepSoundboardObjects(new Date(now), '2026-12-01');
		expect(storage.deleteObjectSpy).toHaveBeenCalledWith(Config.s3.buckets.cdn, key);
	});
	it('retries an earlier failed retention day while processing later days', async () => {
		const now = new Date('2026-12-20T12:00:00Z');
		const kv = new InMemorySoundboardKvStore(() => now.getTime());
		const storage = new MockStorageService();
		setSoundboardDepsForTesting({kv});
		setWorkerDependenciesForTest({storageService: storage});
		const hash = 'b'.repeat(64);
		const rows: Array<TetatetSoundRetentionRow> = [1, 2].map((id) => ({
			day: `2026-12-0${id}`,
			sound_id: BigInt(id),
			hash,
			retain_until: new Date(`2026-12-0${id}T00:00:00Z`),
		}));
		vi.spyOn(SoundboardRepository.prototype, 'listRetention').mockImplementation(async (d) =>
			rows.filter((row) => row.day === d),
		);
		vi.spyOn(SoundboardRepository.prototype, 'getSound').mockResolvedValue(null);
		vi.spyOn(SoundboardRepository.prototype, 'deleteObjectRef').mockResolvedValue();
		vi.spyOn(SoundboardRepository.prototype, 'listObjectRefs').mockResolvedValue([
			{hash, sound_id: 3n, pending_since: null, retain_until: null},
		]);
		vi.spyOn(SoundboardRepository.prototype, 'deleteRetention').mockImplementation(async (d, id) => {
			const index = rows.findIndex((row) => row.day === d && row.sound_id === id);
			if (index >= 0) rows.splice(index, 1);
		});
		const deleteObject = vi.spyOn(storage, 'deleteObject');
		deleteObject.mockRejectedValueOnce(new Error('temporary'));
		await runSweepSoundboardObjects(now, '2026-12-01');
		expect(rows.map((row) => row.sound_id)).toEqual([1n]);
		expect(await kv.getRetentionDone()).toBeNull();
		await runSweepSoundboardObjects(now, '2026-12-01');
		expect(rows).toEqual([]);
		expect(await kv.getRetentionDone()).toBe('2026-12-19');
		expect(deleteObject).not.toHaveBeenCalledWith(Config.s3.buckets.cdn, soundboardObjectKey(hash));
	});
	it('removes stale pending references but protects fresh ones', async () => {
		const now = new Date('2026-12-20T12:00:00Z');
		const time = now.getTime();
		const kv = new InMemorySoundboardKvStore(() => time);
		const storage = new MockStorageService();
		setSoundboardDepsForTesting({kv});
		setWorkerDependenciesForTest({storageService: storage});
		const hash = 'c'.repeat(64);
		const key = soundboardObjectKey(hash);
		const refs: Array<TetatetSoundObjectRefRow> = [
			{hash, sound_id: 1n, pending_since: new Date(time - 2 * 3_600_000), retain_until: null},
		];
		vi.spyOn(SoundboardRepository.prototype, 'listRetention').mockResolvedValue([]);
		vi.spyOn(SoundboardRepository.prototype, 'listObjectRefs').mockImplementation(async () => [...refs]);
		vi.spyOn(SoundboardRepository.prototype, 'getSound').mockResolvedValue(null);
		vi.spyOn(SoundboardRepository.prototype, 'deleteObjectRef').mockImplementation(async () => {
			refs.length = 0;
		});
		vi.spyOn(storage, 'listObjects').mockResolvedValue([{key, lastModified: new Date(time - 2 * day)}]);
		vi.spyOn(storage, 'getObjectMetadata').mockResolvedValue({
			contentLength: 1,
			contentType: 'audio/wav',
			lastModified: new Date(time - 2 * day),
		});
		await runSweepSoundboardObjects(now, '2026-12-20');
		expect(storage.deleteObjectSpy).not.toHaveBeenCalled();
		refs[0].pending_since = new Date(time - 25 * 3_600_000);
		await runSweepSoundboardObjects(now, '2026-12-20');
		expect(refs).toEqual([]);
		expect(storage.deleteObjectSpy).toHaveBeenCalledWith(Config.s3.buckets.cdn, key);
	});
});

it('repairs a stale pending reference to a live sound during retention and orphan checks', async () => {
	const now = new Date('2026-12-20T12:00:00Z');
	const kv = new InMemorySoundboardKvStore(() => now.getTime());
	const storage = new MockStorageService();
	setSoundboardDepsForTesting({kv});
	setWorkerDependenciesForTest({storageService: storage});
	const hash = 'e'.repeat(64);
	const key = soundboardObjectKey(hash);
	const ref: TetatetSoundObjectRefRow = {
		hash,
		sound_id: 2n,
		pending_since: new Date(now.getTime() - 25 * 3_600_000),
		retain_until: null,
	};
	const retention = {day: '2026-12-19', sound_id: 1n, hash, retain_until: new Date('2026-12-19T00:00:00Z')};
	vi.spyOn(SoundboardRepository.prototype, 'listRetention').mockImplementation(async (day) =>
		day === retention.day ? [retention] : [],
	);
	vi.spyOn(SoundboardRepository.prototype, 'getSound').mockImplementation(async (id) =>
		id === 2n ? ({state: 'live'} as Awaited<ReturnType<SoundboardRepository['getSound']>>) : null,
	);
	vi.spyOn(SoundboardRepository.prototype, 'deleteObjectRef').mockResolvedValue();
	vi.spyOn(SoundboardRepository.prototype, 'deleteRetention').mockResolvedValue();
	vi.spyOn(SoundboardRepository.prototype, 'listObjectRefs').mockResolvedValue([ref]);
	const repair = vi.spyOn(SoundboardRepository.prototype, 'upsertObjectRef').mockImplementation(async (row) => {
		Object.assign(ref, row);
	});
	vi.spyOn(storage, 'listObjects').mockResolvedValue([{key, lastModified: new Date(now.getTime() - 2 * day)}]);
	await runSweepSoundboardObjects(now, retention.day);
	expect(repair).toHaveBeenCalledWith({...ref, pending_since: null});
	expect(ref.pending_since).toBeNull();
	expect(storage.deleteObjectSpy).not.toHaveBeenCalledWith(Config.s3.buckets.cdn, key);
});

it('clears the def release marker of a formerly default sound at retention purge', async () => {
	const now = new Date('2026-12-20T12:00:00Z');
	const kv = new InMemorySoundboardKvStore(() => now.getTime());
	const storage = new MockStorageService();
	setSoundboardDepsForTesting({kv});
	setWorkerDependenciesForTest({storageService: storage});
	const hash = 'd'.repeat(64);
	const retention = {day: '2026-12-19', sound_id: 7n, hash, retain_until: new Date('2026-12-19T00:00:00Z')};
	vi.spyOn(SoundboardRepository.prototype, 'listRetention').mockImplementation(async (day) =>
		day === retention.day ? [retention] : [],
	);
	vi.spyOn(SoundboardRepository.prototype, 'getSound').mockImplementation(async (id) =>
		id === 7n
			? ({
					sound_id: 7n,
					state: 'deleted',
					owner_kind: 'guild',
					owner_id: 3n,
					is_default: true,
					approval: null,
				} as Awaited<ReturnType<SoundboardRepository['getSound']>>)
			: null,
	);
	vi.spyOn(SoundboardRepository.prototype, 'deleteObjectRef').mockResolvedValue();
	vi.spyOn(SoundboardRepository.prototype, 'deleteSoundRows').mockResolvedValue();
	vi.spyOn(SoundboardRepository.prototype, 'deleteRetention').mockResolvedValue();
	vi.spyOn(SoundboardRepository.prototype, 'listObjectRefs').mockResolvedValue([]);
	const clear = vi.spyOn(kv, 'clearQuotaRelease');
	await runSweepSoundboardObjects(now, retention.day);
	expect(clear).toHaveBeenCalledWith('guild:3', '7');
	expect(clear).toHaveBeenCalledWith('def:3', '7');
});

it('revisits a retention day already passed when repairing a deleted sound', async () => {
	const now = new Date('2027-01-15T12:00:00Z');
	const retain = new Date('2026-12-01T12:00:00Z');
	const kv = new InMemorySoundboardKvStore(() => now.getTime());
	const storage = new MockStorageService();
	setSoundboardDepsForTesting({kv});
	setWorkerDependenciesForTest({storageService: storage});
	await kv.markDeleting('1', now.getTime() - 11 * 60_000);
	await kv.setRetentionDone('2027-01-14');
	const sound = {sound_id: 1n, hash: 'f'.repeat(64), state: 'deleted', retain_until: retain};
	vi.spyOn(SoundboardRepository.prototype, 'getSound').mockResolvedValue(
		sound as Awaited<ReturnType<SoundboardRepository['getSound']>>,
	);
	vi.spyOn(SoundboardRepository.prototype, 'upsertObjectRef').mockResolvedValue();
	vi.spyOn(SoundboardRepository.prototype, 'upsertRetention').mockResolvedValue();
	const list = vi.spyOn(SoundboardRepository.prototype, 'listRetention').mockResolvedValue([]);
	await runSweepSoundboardObjects(now);
	expect(list).toHaveBeenCalledWith('2026-12-01');
	expect(await kv.getRetentionDone()).toBe('2027-01-14');
});

it('purges a service deletion after retention and completes a stuck deletion', async () => {
	const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
	const {createTestAccount} = await import('@app/api/auth/tests/AuthTestUtils');
	const {registerSoundboardRoutes} = await import('@app/api/tetatet/soundboard/SoundboardRoutes');
	const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
		'@app/api/tetatet/soundboard/testing/SoundboardTestServices'
	);
	const {makeTestWav} = await import('@app/api/tetatet/soundboard/testing/SoundboardWavFixtures');
	const {soundboardTombstoneKey} = await import('@app/api/tetatet/soundboard/SoundboardKeys');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const start = Date.parse('2026-11-02T12:00:00Z');
		deps.setNow(start);
		const owner = await createTestAccount(harness);
		const root = '/tetatet/soundboard/@me/sounds';
		const headers = {authorization: owner.token};
		const response = await harness.requestJson({
			path: root,
			method: 'POST',
			headers,
			body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64')},
		});
		expect(response.status).toBe(201);
		const sound = (await response.json()) as {id: string; hash: string};
		harness.storageService.configure({shouldFailUpload: true});
		expect((await harness.requestJson({path: `${root}/${sound.id}`, method: 'DELETE', headers})).status).toBe(500);
		harness.storageService.configure({shouldFailUpload: false});
		const realUpsertRetention = SoundboardRepository.prototype.upsertRetention;
		const retentionWrite = vi
			.spyOn(SoundboardRepository.prototype, 'upsertRetention')
			.mockRejectedValueOnce(new Error('temporary'));
		deps.setNow(start + 11 * 60_000);
		await runSweepSoundboardObjects(new Date(start + 11 * 60_000));
		const repo = new SoundboardRepository();
		const deleted = await repo.getSound(BigInt(sound.id));
		expect(deleted?.state).toBe('deleted');
		const retention = deleted?.retain_until as Date;
		expect(await repo.listRetention(retention.toISOString().slice(0, 10))).toEqual([]);
		retentionWrite.mockImplementation(realUpsertRetention);
		await runSweepSoundboardObjects(new Date(start + 11 * 60_000));
		expect(await repo.listRetention(retention.toISOString().slice(0, 10))).toHaveLength(1);
		expect(await deps.kv.listDeletingBefore(start + 12 * 60_000)).toEqual([]);
		deps.setNow(retention.getTime() - day);
		await runSweepSoundboardObjects(new Date(retention.getTime() - day));
		expect(
			await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardObjectKey(sound.hash)),
		).not.toBeNull();
		deps.setNow(retention.getTime() + day);
		await runSweepSoundboardObjects(new Date(retention.getTime() + day));
		expect(await repo.getSound(BigInt(sound.id))).toBeNull();
		expect(await repo.listRetention(retention.toISOString().slice(0, 10))).toEqual([]);
		expect(
			await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardObjectKey(sound.hash)),
		).toBeNull();
		expect(
			await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardTombstoneKey(sound.id)),
		).toBeNull();
	} finally {
		resetSoundboardTestServices();
		clearWorkerDependencies();
		await harness.shutdown();
	}
});

it('leaves a sound live when deletion fails before its state changes, and drops the stale marker', async () => {
	const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
	const {createTestAccount} = await import('@app/api/auth/tests/AuthTestUtils');
	const {registerSoundboardRoutes} = await import('@app/api/tetatet/soundboard/SoundboardRoutes');
	const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
		'@app/api/tetatet/soundboard/testing/SoundboardTestServices'
	);
	const {makeTestWav} = await import('@app/api/tetatet/soundboard/testing/SoundboardWavFixtures');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const start = Date.parse('2026-11-02T12:00:00Z');
		deps.setNow(start);
		const owner = await createTestAccount(harness);
		const root = '/tetatet/soundboard/@me/sounds';
		const headers = {authorization: owner.token};
		const response = await harness.requestJson({
			path: root,
			method: 'POST',
			headers,
			body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64')},
		});
		const sound = (await response.json()) as {id: string};
		const repo = new SoundboardRepository();
		vi.spyOn(deps.kv, 'markDeleting').mockRejectedValueOnce(new Error('marker'));
		expect((await harness.requestJson({path: `${root}/${sound.id}`, method: 'DELETE', headers})).status).toBe(500);
		expect((await repo.getSound(BigInt(sound.id)))?.state).toBe('live');
		vi.spyOn(SoundboardRepository.prototype, 'updateSound').mockRejectedValueOnce(new Error('row'));
		expect((await harness.requestJson({path: `${root}/${sound.id}`, method: 'DELETE', headers})).status).toBe(500);
		expect((await repo.getSound(BigInt(sound.id)))?.state).toBe('live');
		expect(await deps.kv.listDeletingBefore(start + 1)).toEqual([sound.id]);
		deps.setNow(start + 11 * 60_000);
		await runSweepSoundboardObjects(new Date(start + 11 * 60_000));
		expect(await deps.kv.listDeletingBefore(start + 12 * 60_000)).toEqual([]);
		expect((await repo.getSound(BigInt(sound.id)))?.state).toBe('live');
		expect((await harness.requestJson({path: `${root}/${sound.id}`, method: 'DELETE', headers})).status).toBe(204);
		expect((await repo.getSound(BigInt(sound.id)))?.state).toBe('deleted');
	} finally {
		resetSoundboardTestServices();
		clearWorkerDependencies();
		await harness.shutdown();
	}
});

it.each([41, 70])('reaches a retention row %i days overdue and advances to yesterday', async (overdue) => {
	const now = new Date('2027-03-15T12:00:00Z');
	const time = now.getTime();
	const kv = new InMemorySoundboardKvStore(() => time);
	const storage = new MockStorageService();
	setSoundboardDepsForTesting({kv});
	setWorkerDependenciesForTest({storageService: storage});
	const date = new Date(time - overdue * day).toISOString().slice(0, 10);
	if (overdue === 70) await kv.setRetentionDone(new Date(time - (overdue + 1) * day).toISOString().slice(0, 10));
	const row = {day: date, sound_id: 1n, hash: 'd'.repeat(64), retain_until: new Date(time - overdue * day)};
	vi.spyOn(SoundboardRepository.prototype, 'listRetention').mockImplementation(async (d) => (d === date ? [row] : []));
	vi.spyOn(SoundboardRepository.prototype, 'getSound').mockResolvedValue(null);
	vi.spyOn(SoundboardRepository.prototype, 'deleteObjectRef').mockResolvedValue();
	vi.spyOn(SoundboardRepository.prototype, 'listObjectRefs').mockResolvedValue([]);
	const purge = vi.spyOn(SoundboardRepository.prototype, 'deleteRetention').mockResolvedValue();
	await runSweepSoundboardObjects(now, date);
	expect(purge).toHaveBeenCalledWith(date, 1n);
	expect(await kv.getRetentionDone()).toBe('2027-03-14');
});

it('serializes orphan deletion with uploads in both orders', async () => {
	const {createHash} = await import('node:crypto');
	const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
	const {createTestAccount} = await import('@app/api/auth/tests/AuthTestUtils');
	const {registerSoundboardRoutes} = await import('@app/api/tetatet/soundboard/SoundboardRoutes');
	const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
		'@app/api/tetatet/soundboard/testing/SoundboardTestServices'
	);
	const {makeTestWav} = await import('@app/api/tetatet/soundboard/testing/SoundboardWavFixtures');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	let release = () => {};
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const now = Date.parse('2026-11-05T12:00:00Z');
		deps.setNow(now);
		const owner = await createTestAccount(harness);
		const wav = makeTestWav({sampleRate: 8000, durationMs: 200});
		const hash = createHash('sha256').update(wav).digest('hex');
		const key = soundboardObjectKey(hash);
		const bucket = Config.s3.buckets.cdn;
		const storage = harness.storageService;
		await storage.uploadObject({bucket, key, body: wav});
		const list = vi
			.spyOn(storage, 'listObjects')
			.mockResolvedValue([{key, lastModified: new Date(now - 25 * 3_600_000)}]);
		const realHead = storage.getObjectMetadata.bind(storage);
		vi.spyOn(storage, 'getObjectMetadata').mockImplementation(async (b, k) => {
			const metadata = await realHead(b, k);
			return metadata ? {...metadata, lastModified: new Date(now - 25 * 3_600_000)} : null;
		});
		const request = () =>
			harness.requestJson({
				path: '/tetatet/soundboard/@me/sounds',
				method: 'POST',
				headers: {authorization: owner.token},
				body: {name: 'sound', audio: Buffer.from(wav).toString('base64')},
			});
		let entered!: () => void;
		let started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const realUpload = storage.uploadObject.bind(storage);
		const uploadSpy = vi.spyOn(storage, 'uploadObject').mockImplementation(async (params) => {
			entered();
			await gate;
			await realUpload(params);
		});
		const first = request();
		await started;
		await runSweepSoundboardObjects(new Date(now));
		expect(await realHead(bucket, key)).not.toBeNull();
		release();
		expect((await first).status).toBe(201);
		uploadSpy.mockRestore();
		await runSweepSoundboardObjects(new Date(now));
		expect(await realHead(bucket, key)).not.toBeNull();
		const repo = new SoundboardRepository();
		const refs = await repo.listObjectRefs(hash);
		for (const ref of refs) await repo.deleteObjectRef(hash, ref.sound_id);
		started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const realDelete = storage.deleteObject.bind(storage);
		vi.spyOn(storage, 'deleteObject').mockImplementation(async (b, k) => {
			if (k === key) {
				entered();
				await gate;
			}
			await realDelete(b, k);
		});
		const sweep = runSweepSoundboardObjects(new Date(now));
		await started;
		let reserved!: () => void;
		const reservation = new Promise<void>((resolve) => {
			reserved = resolve;
		});
		const reserve = deps.kv.reserveQuota.bind(deps.kv);
		vi.spyOn(deps.kv, 'reserveQuota').mockImplementation(async (...args) => {
			const result = await reserve(...args);
			reserved();
			return result;
		});
		const second = request();
		await reservation;
		release();
		await sweep;
		expect((await second).status).toBe(201);
		expect(await realHead(bucket, key)).not.toBeNull();
		expect(
			(await repo.listObjectRefs(hash)).some((ref) => ref.pending_since === null && ref.retain_until === null),
		).toBe(true);
		list.mockRestore();
	} finally {
		release();
		vi.restoreAllMocks();
		resetSoundboardTestServices();
		clearWorkerDependencies();
		await harness.shutdown();
	}
});

it('retains a deleted guild sound for 30 days and then purges it', async () => {
	const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
	const {registerSoundboardRoutes} = await import('@app/api/tetatet/soundboard/SoundboardRoutes');
	const {setupSoundboardGuild, uploadGuildSound} = await import(
		'@app/api/tetatet/soundboard/testing/SoundboardGuildFixtures'
	);
	const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
		'@app/api/tetatet/soundboard/testing/SoundboardTestServices'
	);
	const {soundboardTombstoneKey} = await import('@app/api/tetatet/soundboard/SoundboardKeys');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const start = Date.parse('2026-11-02T12:00:00Z');
		deps.setNow(start);
		const {guild, owner} = await setupSoundboardGuild(harness);
		const response = await uploadGuildSound(harness, owner.token, guild.id);
		expect(response.status).toBe(201);
		const sound = (await response.json()) as {id: string; hash: string};
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`,
					method: 'DELETE',
					headers: {authorization: owner.token},
				})
			).status,
		).toBe(204);
		const repo = new SoundboardRepository();
		const bucket = Config.s3.buckets.cdn;
		deps.setNow(start + 29 * day);
		await runSweepSoundboardObjects(new Date(start + 29 * day));
		expect(await repo.getSound(BigInt(sound.id))).not.toBeNull();
		expect(await repo.listObjectRefs(sound.hash)).toHaveLength(1);
		expect(await harness.storageService.getObjectMetadata(bucket, soundboardObjectKey(sound.hash))).not.toBeNull();
		expect(await harness.storageService.getObjectMetadata(bucket, soundboardTombstoneKey(sound.id))).not.toBeNull();
		const clearMarker = vi.spyOn(deps.kv, 'clearQuotaRelease');
		deps.setNow(start + 31 * day);
		await runSweepSoundboardObjects(new Date(start + 31 * day));
		expect(clearMarker).toHaveBeenCalledWith(`guild:${guild.id}`, sound.id);
		expect(await repo.getSound(BigInt(sound.id))).toBeNull();
		expect(await repo.listObjectRefs(sound.hash)).toEqual([]);
		expect(await repo.listRetention(new Date(start + 30 * day).toISOString().slice(0, 10))).toEqual([]);
		expect(await harness.storageService.getObjectMetadata(bucket, soundboardObjectKey(sound.hash))).toBeNull();
		expect(await harness.storageService.getObjectMetadata(bucket, soundboardTombstoneKey(sound.id))).toBeNull();
	} finally {
		resetSoundboardTestServices();
		clearWorkerDependencies();
		await harness.shutdown();
	}
});
