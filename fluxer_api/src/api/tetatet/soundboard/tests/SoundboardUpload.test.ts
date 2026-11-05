// SPDX-License-Identifier: AGPL-3.0-or-later
import {createHash} from 'node:crypto';
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {SoundboardError} from '../SoundboardErrors';
import {decodeFailUserKey, objectLockKey, soundboardObjectKey} from '../SoundboardKeys';
import {probeSoundboard} from '../SoundboardProbeClient';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {
	makeTestWav,
	polyglotMp3WithRiffPrefix,
	wavDurationMs,
	wavStereo,
	wavTruncatedData,
	wavWithHeaderSize,
	wavWithListChunk,
} from '../testing/SoundboardWavFixtures';

describe('soundboard upload', () => {
	afterEach(() => {
		resetSoundboardTestServices();
		vi.restoreAllMocks();
	});

	it('queues a third probe until a slot becomes available', async () => {
		const resolvers: Array<(response: Response) => void> = [];
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(() => new Promise((resolve) => resolvers.push(resolve)));
		const probes = [probeSoundboard('a'), probeSoundboard('b'), probeSoundboard('c')];
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		resolvers[0](new Response(JSON.stringify({duration_seconds: 1}), {status: 200}));
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
		resolvers[1](new Response(JSON.stringify({duration_seconds: 2}), {status: 200}));
		resolvers[2](new Response(JSON.stringify({duration_seconds: 3}), {status: 200}));
		expect(await Promise.all(probes)).toEqual([1, 2, 3]);
	});
	it('reports probe capacity failures as unavailable and only a null duration as undecodable', async () => {
		const fetchMock = vi.spyOn(globalThis, 'fetch');
		fetchMock.mockResolvedValueOnce(new Response('', {status: 503}));
		await expect(probeSoundboard('a')).rejects.toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE'});
		fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
		await expect(probeSoundboard('a')).rejects.toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE'});
		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({duration_seconds: null}), {status: 200}));
		expect(await probeSoundboard('a')).toBeNull();
	});
	it('gives a queued probe its own wait budget before the fetch timeout starts', async () => {
		vi.useFakeTimers();
		try {
			const resolvers: Array<(response: Response) => void> = [];
			const signals: Array<AbortSignal | null | undefined> = [];
			const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
				signals.push(init?.signal);
				return new Promise((resolve) => resolvers.push(resolve));
			});
			const held = [probeSoundboard('a'), probeSoundboard('b')];
			const queued = probeSoundboard('c');
			const timedOut = expect(queued).rejects.toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE'});
			await vi.advanceTimersByTimeAsync(2499);
			expect(fetchMock).toHaveBeenCalledTimes(2);
			const late = probeSoundboard('d');
			await vi.advanceTimersByTimeAsync(1);
			await timedOut;
			for (const resolve of resolvers.splice(0)) {
				resolve(new Response(JSON.stringify({duration_seconds: 1}), {status: 200}));
			}
			expect(await Promise.all(held)).toEqual([1, 1]);
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
			expect(signals[2]?.aborted).toBe(false);
			resolvers[0](new Response(JSON.stringify({duration_seconds: 2}), {status: 200}));
			expect(await late).toBe(2);
		} finally {
			vi.useRealTimers();
		}
	});
	it('returns 503 without counting a decode failure when the probe is unavailable', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			deps.probe = vi.fn(async () => {
				throw new SoundboardError('SOUNDBOARD_UNAVAILABLE', 503);
			});
			for (let i = 0; i < 6; i++) {
				const response = await harness.requestJson({
					path: '/tetatet/soundboard/@me/sounds',
					method: 'POST',
					headers: {authorization: account.token},
					body: {
						name: 'sound',
						audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64'),
					},
				});
				expect(response.status).toBe(503);
			}
			expect(deps.probe).toHaveBeenCalledTimes(6);
			expect(await harness.kvProvider.get(decodeFailUserKey(account.userId))).toBeNull();
		} finally {
			await harness.shutdown();
		}
	});
	it('uploads, lists signed URLs and rejects bad audio and repeated decode failures', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const headers = {authorization: account.token};
			const path = '/tetatet/soundboard/@me/sounds';
			const send = (audio: Uint8Array) =>
				harness.requestJson({
					path,
					method: 'POST',
					headers,
					body: {name: 'test', audio: Buffer.from(audio).toString('base64')},
				});
			const response = await send(makeTestWav({sampleRate: 48000, durationMs: 1000}));
			expect(response.status).toBe(201);
			const sound = (await response.json()) as {id: string; hash: string; url: string};
			expect(
				verifySoundboardUrl(`http://test${sound.url.slice(sound.url.indexOf('/tetatet-soundboard/'))}`, {
					secret: Config.mediaProxy.secretKey,
					nowSeconds: Math.floor(Date.now() / 1000),
				})?.userId,
			).toBe(account.userId);
			expect(
				await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardObjectKey(sound.hash)),
			).not.toBeNull();
			const listing = await harness.requestJson({path: '/tetatet/soundboard/@me', headers});
			expect(((await listing.json()) as {sounds: Array<{id: string}>}).sounds[0].id).toBe(sound.id);
			for (const fixture of [wavStereo(), wavTruncatedData(), wavWithListChunk()]) {
				const bad = await send(fixture);
				expect(bad.status).toBe(400);
				expect(await bad.json()).toMatchObject({code: 'SOUNDBOARD_INVALID_AUDIO', reason: 'format'});
			}
			const polyglot = await send(polyglotMp3WithRiffPrefix());
			expect(await polyglot.json()).toMatchObject({code: 'SOUNDBOARD_INVALID_AUDIO', reason: 'format'});
			const durationBad = await send(wavDurationMs(5300));
			expect(await durationBad.json()).toMatchObject({code: 'SOUNDBOARD_INVALID_AUDIO', reason: 'duration'});
			const blocked = await send(wavWithHeaderSize(0xffffffff));
			expect(blocked.status).toBe(429);
			// The malformed WAVs have exhausted the decode budget.
			deps.probe = vi.fn(async () => null);
			const audio = makeTestWav({sampleRate: 48000, durationMs: 200});
			const locked = await send(audio);
			expect(locked.status).toBe(429);
			expect(deps.probe).toHaveBeenCalledTimes(0);
		} finally {
			await harness.shutdown();
		}
	});

	it('blocks the sixth failed decode before probing', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			deps.probe = vi.fn(async () => null);
			for (let i = 0; i < 6; i++) {
				const response = await harness.requestJson({
					path: '/tetatet/soundboard/@me/sounds',
					method: 'POST',
					headers: {authorization: account.token},
					body: {
						name: 'sound',
						audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64'),
					},
				});
				expect(response.status).toBe(i === 5 ? 429 : 400);
				if (i < 5) expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_INVALID_AUDIO', reason: 'decode'});
			}
			expect(deps.probe).toHaveBeenCalledTimes(5);
		} finally {
			await harness.shutdown();
		}
	});
	it('releases quota and pending reference when storage fails', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			vi.spyOn(harness.storageService, 'uploadObject').mockRejectedValueOnce(new Error('storage'));
			const response = await harness.requestJson({
				path: '/tetatet/soundboard/@me/sounds',
				method: 'POST',
				headers: {authorization: account.token},
				body: {name: 'test', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
			});
			expect(response.status).toBe(503);
			expect(await deps.kv.getQuota(`user:${account.userId}`)).toBe(0);
			const scope = `user:${account.userId}`;
			expect(await deps.kv.reconcileQuota(scope, 0, await deps.kv.getQuotaVersion(scope), Date.now(), 3600000)).toBe(
				'set',
			);
			const hash = createHash('sha256')
				.update(makeTestWav({sampleRate: 48000, durationMs: 200}))
				.digest('hex');
			expect(await new SoundboardRepository().listObjectRefs(hash)).toEqual([]);
			expect(await new SoundboardRepository().listByOwner('user', BigInt(account.userId))).toEqual([]);
		} finally {
			await harness.shutdown();
		}
	});
	it.each(['ref', 'lock'] as const)('reports a committed upload as created when %s cleanup fails', async (failure) => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const bytes = makeTestWav({sampleRate: 8000, durationMs: 200});
			const hash = createHash('sha256').update(bytes).digest('hex');
			if (failure === 'ref') {
				const real = SoundboardRepository.prototype.upsertObjectRef;
				vi.spyOn(SoundboardRepository.prototype, 'upsertObjectRef').mockImplementation(function (
					this: SoundboardRepository,
					row,
				) {
					if (row.pending_since === null) return Promise.reject(new Error('ref'));
					return real.call(this, row);
				});
			} else {
				const real = deps.kv.withLock.bind(deps.kv);
				vi.spyOn(deps.kv, 'withLock').mockImplementation(async (key, ttl, fn) => {
					const result = await real(key, ttl, fn);
					if (key === objectLockKey(hash)) throw new SoundboardError('SOUNDBOARD_UNAVAILABLE', 503);
					return result;
				});
			}
			const response = await harness.requestJson({
				path: '/tetatet/soundboard/@me/sounds',
				method: 'POST',
				headers: {authorization: account.token},
				body: {name: 'sound', audio: Buffer.from(bytes).toString('base64')},
			});
			expect(response.status).toBe(201);
			expect(await deps.kv.getQuota(`user:${account.userId}`)).toBe(1);
			const rows = await new SoundboardRepository().listByOwner('user', BigInt(account.userId));
			expect(rows.filter((row) => row.state === 'live')).toHaveLength(1);
		} finally {
			await harness.shutdown();
		}
	});
	it('caps concurrent reservations at 100', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const audio = Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64');
			const responses = await Promise.all(
				Array.from({length: 101}, (_, i) =>
					harness.requestJson({
						path: '/tetatet/soundboard/@me/sounds',
						method: 'POST',
						headers: {authorization: account.token},
						body: {name: `sound${i}`, audio},
					}),
				),
			);
			expect(responses.filter((response) => response.status === 201)).toHaveLength(100);
			const failures = responses.filter((response) => response.status === 400);
			expect(failures).toHaveLength(1);
			expect(await failures[0].json()).toMatchObject({code: 'MAX_SOUNDBOARD_SOUNDS'});
			expect(await deps.kv.getQuota(`user:${account.userId}`)).toBe(100);
			expect(
				(await new SoundboardRepository().listByOwner('user', BigInt(account.userId))).filter(
					(row) => row.state === 'live',
				),
			).toHaveLength(100);
		} finally {
			await harness.shutdown();
		}
	}, 30000);
	it('rejects a probe duration mismatch and enforces the body limit', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const headers = {authorization: account.token};
			const path = '/tetatet/soundboard/@me/sounds';
			const headerBad = await harness.requestJson({
				path,
				method: 'POST',
				headers,
				body: {name: 'bad', audio: Buffer.from(wavWithHeaderSize(0xffffffff)).toString('base64')},
			});
			expect(await headerBad.json()).toMatchObject({code: 'SOUNDBOARD_INVALID_AUDIO', reason: 'format'});
			deps.probe = async () => 0.225;
			const response = await harness.requestJson({
				path,
				method: 'POST',
				headers,
				body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64')},
			});
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_INVALID_AUDIO', reason: 'decode'});
			const overCap = await harness.requestJson({
				path,
				method: 'POST',
				headers,
				body: {name: 'sound', audio: 'a'.repeat(699056)},
			});
			expect(overCap.status).toBe(400);
			expect(await overCap.json()).toMatchObject({code: 'INVALID_FORM_BODY'});
			expect(
				(await harness.requestJson({path, method: 'POST', headers, body: {name: 'sound', audio: 'a'.repeat(720001)}}))
					.status,
			).toBe(413);
		} finally {
			await harness.shutdown();
		}
	});

	it('waits for a released object lock', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const bytes = makeTestWav({sampleRate: 8000, durationMs: 200});
			const hash = createHash('sha256').update(bytes).digest('hex');
			let request!: Promise<Response>;
			await deps.kv.withLock(objectLockKey(hash), 30, async () => {
				request = harness.requestJson({
					path: '/tetatet/soundboard/@me/sounds',
					method: 'POST',
					headers: {authorization: account.token},
					body: {name: 'sound', audio: Buffer.from(bytes).toString('base64')},
				});
				await new Promise((resolve) => setTimeout(resolve, 100));
			});
			expect((await request).status).toBe(201);
		} finally {
			await harness.shutdown();
		}
	});
	it('limits uploads by IP across accounts', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		const previous = Config.dev.disableRateLimits;
		try {
			await installSoundboardTestServices(harness);
			const accounts = await Promise.all(Array.from({length: 3}, () => createTestAccount(harness)));
			Config.dev.disableRateLimits = false;
			for (let i = 0; i < 21; i++) {
				const response = await harness.requestJson({
					path: '/tetatet/soundboard/@me/sounds',
					method: 'POST',
					headers: {authorization: accounts[i % 3].token},
					body: {
						name: 'sound',
						audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64'),
					},
				});
				expect(response.status).toBe(i === 20 ? 429 : 201);
			}
		} finally {
			Config.dev.disableRateLimits = previous;
			await harness.shutdown();
		}
	}, 30000);
	it('releases the reservation if an object lock stays held', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const bytes = makeTestWav({sampleRate: 8000, durationMs: 200});
			const hash = createHash('sha256').update(bytes).digest('hex');
			await deps.kv.withLock(objectLockKey(hash), 30, async () => {
				const response = await harness.requestJson({
					path: '/tetatet/soundboard/@me/sounds',
					method: 'POST',
					headers: {authorization: account.token},
					body: {name: 'sound', audio: Buffer.from(bytes).toString('base64')},
				});
				expect(response.status).toBe(503);
			});
			expect(await deps.kv.getQuota(`user:${account.userId}`)).toBe(0);
		} finally {
			await harness.shutdown();
		}
	}, 10000);
});

describe('multiple upload quotas', () => {
	afterEach(() => {
		resetSoundboardTestServices();
		vi.restoreAllMocks();
	});
	it.each([
		'first full',
		'second full',
		'second throws',
		'storage',
		'purging',
		'deadline',
		'success',
		'commit failure',
	] as const)('settles reservations on %s', async (scenario) => {
		const {createUserID} = await import('@app/api/BrandedTypes');
		const {getUserRepository} = await import('@app/api/middleware/ServiceSingletons');
		const {createSoundForOwner} = await import('../SoundboardSoundService');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const user = (await getUserRepository().findUnique(createUserID(BigInt(account.userId))))!;
			const guild = 123n;
			const scopes = [`sugm:${guild}:${user.id}`, `sug:${guild}`];
			if (scenario === 'first full') await deps.kv.seedQuota(scopes[0], 1);
			if (scenario === 'second full') await deps.kv.seedQuota(scopes[1], 1);
			if (scenario === 'second throws') {
				const seed = deps.kv.seedQuota.bind(deps.kv);
				vi.spyOn(deps.kv, 'seedQuota').mockImplementation(async (scope, count) => {
					if (scope === scopes[1]) throw new SoundboardError('SOUNDBOARD_UNAVAILABLE', 503);
					return seed(scope, count);
				});
			}
			if (scenario === 'storage')
				vi.spyOn(harness.storageService, 'uploadObject').mockRejectedValueOnce(new Error('storage'));
			if (scenario === 'purging') await deps.kv.markGuildPurging(String(guild));
			const now = Date.now();
			deps.setNow(now);
			if (scenario === 'deadline') {
				const upload = harness.storageService.uploadObject.bind(harness.storageService);
				vi.spyOn(harness.storageService, 'uploadObject').mockImplementation(async (...args) => {
					const result = await upload(...args);
					deps.setNow(now + 2);
					return result;
				});
			}
			if (scenario === 'commit failure') {
				const commit = deps.kv.commitQuota.bind(deps.kv);
				vi.spyOn(deps.kv, 'commitQuota').mockImplementation(async (scope, id) => {
					if (scope === scopes[0]) throw new Error('commit');
					return commit(scope, id);
				});
			}
			const bytes = makeTestWav({sampleRate: 8000, durationMs: 200});
			const hash = createHash('sha256').update(bytes).digest('hex');
			const call = createSoundForOwner({
				user,
				ipKey: null,
				name: 'pending',
				base64: Buffer.from(bytes).toString('base64'),
				owner: {kind: 'guild', id: guild},
				quotas: scopes.map((scope) => ({
					scope,
					limit: 1,
					full: () => new SoundboardError('MAX_SOUNDBOARD_SUGGESTIONS', 400),
				})),
				initial: {state: 'pending', approval: 'pending'},
				soundId: 999n,
				...(scenario === 'deadline' ? {writeDeadlineMs: now + 1} : {}),
			});
			if (scenario === 'success' || scenario === 'commit failure') {
				expect(await call).toMatchObject({sound_id: 999n, state: 'pending', approval: 'pending'});
				expect(await new SoundboardRepository().listByOwner('guild', guild)).toMatchObject([
					{state: 'pending', approval: 'pending'},
				]);
				expect(await deps.kv.getQuota(scopes[1])).toBe(1);
				if (scenario === 'commit failure') expect(deps.kv.commitQuota).toHaveBeenCalledTimes(2);
				else expect(await deps.kv.getQuota(scopes[0])).toBe(1);
			} else {
				let status = 503;
				if (scenario.includes('full')) status = 400;
				if (scenario === 'purging') status = 404;
				await expect(call).rejects.toMatchObject({status});
				expect(await new SoundboardRepository().getSound(999n)).toBeNull();
				expect(await new SoundboardRepository().listObjectRefs(hash)).toEqual([]);
				expect(await deps.kv.getQuota(scopes[0])).toBe(scenario === 'first full' ? 1 : 0);
				if (scenario !== 'first full' && scenario !== 'second throws')
					expect(await deps.kv.getQuota(scopes[1])).toBe(scenario === 'second full' ? 1 : 0);
				if (scenario === 'first full') expect(await deps.kv.getQuota(scopes[1])).toBeNull();
			}
		} finally {
			await harness.shutdown();
		}
	});
});
