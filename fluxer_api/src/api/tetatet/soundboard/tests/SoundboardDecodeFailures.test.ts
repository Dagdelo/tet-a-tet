// SPDX-License-Identifier: AGPL-3.0-or-later
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {decodeFailUserKey} from '../SoundboardKeys';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

describe('soundboard decode-failure counters', () => {
	afterEach(() => {
		resetSoundboardTestServices();
		vi.restoreAllMocks();
	});

	it('retries a failed expiration on the next failure', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			deps.probe = vi.fn(async () => null);
			const expire = vi.spyOn(harness.kvProvider, 'expire').mockRejectedValueOnce(new Error('expire'));
			const send = () =>
				harness.requestJson({
					path: '/tetatet/soundboard/@me/sounds',
					method: 'POST',
					headers: {authorization: account.token},
					body: {
						name: 'sound',
						audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64'),
					},
				});
			expect((await send()).status).toBe(503);
			const key = decodeFailUserKey(account.userId);
			expect(await harness.kvProvider.ttl(key)).toBe(-1);
			expect((await send()).status).toBe(400);
			expect(expire.mock.calls.filter(([name]) => name === key)).toHaveLength(2);
			expect(await harness.kvProvider.ttl(key)).toBeGreaterThan(3500);
		} finally {
			await harness.shutdown();
		}
	});

	it('repairs a full counter that has no expiration', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const key = decodeFailUserKey(account.userId);
			await harness.kvProvider.set(key, '5');
			const response = await harness.requestJson({
				path: '/tetatet/soundboard/@me/sounds',
				method: 'POST',
				headers: {authorization: account.token},
				body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64')},
			});
			expect(response.status).toBe(429);
			expect(await response.json()).toMatchObject({retry_after: 3600});
			expect(await harness.kvProvider.ttl(key)).toBeGreaterThan(3500);
		} finally {
			await harness.shutdown();
		}
	});
});
