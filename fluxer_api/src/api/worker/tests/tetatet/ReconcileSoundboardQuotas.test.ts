// SPDX-License-Identifier: AGPL-3.0-or-later

import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {SoundboardReferenceRepository} from '@app/api/tetatet/soundboard/SoundboardReferenceRepository';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {setSoundboardDepsForTesting} from '@app/api/tetatet/soundboard/SoundboardServices';
import {InMemorySoundboardKvStore} from '@app/api/tetatet/soundboard/testing/InMemorySoundboardKvStore';
import {runReconcileSoundboardQuotas} from '@app/api/worker/tasks/tetatet/ReconcileSoundboardQuotas';
import {validateLaneCompleteness} from '@app/api/worker/WorkerLaneConfig';
import {workerTasks} from '@app/api/worker/WorkerTaskRegistry';
import {afterEach, describe, expect, it, vi} from 'vitest';

afterEach(() => {
	vi.restoreAllMocks();
	setSoundboardDepsForTesting(null);
});
describe('soundboard quota worker', () => {
	it('registers both jobs in a lane', () => {
		expect(() => validateLaneCompleteness(workerTasks)).not.toThrow();
	});
	it('repairs counts, drops stale reservations, and keeps fresh reservations', async () => {
		const now = Date.parse('2026-12-01T00:00:00Z');
		const kv = new InMemorySoundboardKvStore(() => now);
		setSoundboardDepsForTesting({kv});
		vi.spyOn(SoundboardRepository.prototype, 'listByOwner').mockResolvedValue(
			Array.from(
				{length: 3},
				() => ({state: 'live'}) as Awaited<ReturnType<SoundboardRepository['listByOwner']>>[number],
			),
		);
		for (const id of ['1', '2', '3']) await kv.seedQuota(`user:${id}`, 7);
		await kv.reserveQuota('user:2', 100, 'stale', now - 900_000);
		await kv.reserveQuota('user:3', 100, 'fresh', now);
		await runReconcileSoundboardQuotas(new Date(now));
		expect(await kv.getQuota('user:1')).toBe(3);
		expect(await kv.getQuota('user:2')).toBe(3);
		expect(await kv.getQuota('user:3')).toBe(8);
		await kv.commitQuota('user:3', 'fresh');
		await runReconcileSoundboardQuotas(new Date(now));
		expect(await kv.getQuota('user:3')).toBe(3);
	});
	it('reconciles guild and default scopes and skips unknown scopes', async () => {
		vi.spyOn(sharedTestLogger, 'info');
		const kv = new InMemorySoundboardKvStore();
		setSoundboardDepsForTesting({kv});
		vi.spyOn(SoundboardRepository.prototype, 'listByOwner').mockResolvedValue(
			Array.from(
				{length: 4},
				(_, i) =>
					({state: 'live', is_default: i < 2}) as Awaited<ReturnType<SoundboardRepository['listByOwner']>>[number],
			),
		);
		await kv.seedQuota('guild:1', 9);
		await kv.seedQuota('def:1', 5);
		await kv.seedQuota('foo:1', 7);
		await runReconcileSoundboardQuotas();
		expect(await kv.getQuota('guild:1')).toBe(4);
		expect(await kv.getQuota('def:1')).toBeNull();
		expect(await kv.listQuotaScopes()).not.toContain('def:1');
		expect(sharedTestLogger.info).toHaveBeenCalledWith(expect.objectContaining({dropped: 1}), expect.any(String));
		await runReconcileSoundboardQuotas();
		expect(sharedTestLogger.info).toHaveBeenLastCalledWith(expect.objectContaining({dropped: 0}), expect.any(String));
		expect(await kv.getQuota('foo:1')).toBe(7);
	});
	it('retries a default scope whose key deletion failed', async () => {
		const kv = new InMemorySoundboardKvStore();
		setSoundboardDepsForTesting({kv});
		await kv.seedQuota('def:1', 5);
		kv.retireQuotaScopeGap = async () => {
			throw new Error('kv down');
		};
		await runReconcileSoundboardQuotas();
		expect(await kv.listQuotaScopes()).toContain('def:1');
		kv.retireQuotaScopeGap = null;
		await runReconcileSoundboardQuotas();
		expect(await kv.getQuota('def:1')).toBeNull();
		expect(await kv.listQuotaScopes()).not.toContain('def:1');
	});
	it('rejects a count read before a reservation and commit', async () => {
		const kv = new InMemorySoundboardKvStore();
		setSoundboardDepsForTesting({kv});
		await kv.seedQuota('user:1', 7);
		vi.spyOn(SoundboardRepository.prototype, 'listByOwner').mockImplementationOnce(async () => {
			await kv.reserveQuota('user:1', 100, 'new', Date.now());
			await kv.commitQuota('user:1', 'new');
			return [];
		});
		await runReconcileSoundboardQuotas();
		expect(await kv.getQuota('user:1')).toBe(8);
	});
	it('reconciles every seeded scope', async () => {
		const kv = new InMemorySoundboardKvStore();
		setSoundboardDepsForTesting({kv});
		vi.spyOn(SoundboardRepository.prototype, 'listByOwner').mockResolvedValue([]);
		for (let i = 0; i < 1500; i++) await kv.seedQuota(`user:${i}`, 7);
		await runReconcileSoundboardQuotas();
		expect(await Promise.all((await kv.listQuotaScopes()).map((scope) => kv.getQuota(scope)))).toEqual(
			Array(1500).fill(0),
		);
	});
});

it('keeps the reservation for an upload paused before the sound insert', async () => {
	const {createApiTestHarness} = await import('@app/api/test/ApiTestHarness');
	const {createTestAccount} = await import('@app/api/auth/tests/AuthTestUtils');
	const {registerSoundboardRoutes} = await import('@app/api/tetatet/soundboard/SoundboardRoutes');
	const {installSoundboardTestServices, resetSoundboardTestServices} = await import(
		'@app/api/tetatet/soundboard/testing/SoundboardTestServices'
	);
	const {makeTestWav} = await import('@app/api/tetatet/soundboard/testing/SoundboardWavFixtures');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	let release!: () => void;
	try {
		const deps = await installSoundboardTestServices(harness);
		const owner = await createTestAccount(harness);
		let entered!: () => void;
		const started = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const original = harness.storageService.uploadObject.bind(harness.storageService);
		vi.spyOn(harness.storageService, 'uploadObject').mockImplementation(async (params) => {
			entered();
			await gate;
			await original(params);
		});
		const request = harness.requestJson({
			path: '/tetatet/soundboard/@me/sounds',
			method: 'POST',
			headers: {authorization: owner.token},
			body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64')},
		});
		await started;
		const scope = `user:${owner.userId}`;
		await runReconcileSoundboardQuotas();
		expect(await deps.kv.getQuota(scope)).toBe(1);
		release();
		expect((await request).status).toBe(201);
		await runReconcileSoundboardQuotas();
		expect(await deps.kv.getQuota(scope)).toBe(1);
	} finally {
		release?.();
		vi.restoreAllMocks();
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it('reconciles favorites without marking the scope unknown', async () => {
	const kv = new InMemorySoundboardKvStore();
	setSoundboardDepsForTesting({kv});
	await kv.seedQuota('fav:1', 9);
	vi.spyOn(SoundboardReferenceRepository.prototype, 'countFavorites').mockResolvedValue(4);
	const info = vi.spyOn(sharedTestLogger, 'info');
	await runReconcileSoundboardQuotas();
	expect(await kv.getQuota('fav:1')).toBe(4);
	expect(info).toHaveBeenCalledWith(expect.objectContaining({unknown: 0}), expect.any(String));
});
