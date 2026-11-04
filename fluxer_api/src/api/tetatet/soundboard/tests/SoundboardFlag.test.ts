// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, describe, expect, it} from 'vitest';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

describe('soundboard flag', () => {
	afterEach(() => resetSoundboardTestServices());

	it('checks the flag before an exhausted mutate bucket', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		const previous = Config.dev.disableRateLimits;
		try {
			const deps = await installSoundboardTestServices(harness);
			const account = await createTestAccount(harness);
			const headers = {authorization: account.token, 'x-fluxer-test-enable-rate-limits': 'true'};
			const path = '/tetatet/soundboard/@me/sounds/123';
			Config.dev.disableRateLimits = false;
			for (let i = 0; i < 30; i++) {
				expect((await harness.requestJson({method: 'PATCH', path, headers, body: {name: 'x'}})).status).toBe(404);
			}
			expect((await harness.requestJson({method: 'PATCH', path, headers, body: {name: 'x'}})).status).toBe(429);
			await deps.resetFlag();
			const response = await harness.requestJson({method: 'PATCH', path, headers, body: {}});
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
		} finally {
			Config.dev.disableRateLimits = previous;
			await harness.shutdown();
		}
	});
	it('rejects every library route before validation', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const account = await createTestAccount(harness);
			const headers = {authorization: account.token};
			for (const [method, path, body] of [
				['GET', '/tetatet/soundboard/@me', undefined],
				['POST', '/tetatet/soundboard/@me/sounds', {audio: '!'.repeat(700000)}],
				['PATCH', '/tetatet/soundboard/@me/sounds/123', {}],
				['DELETE', '/tetatet/soundboard/@me/sounds/123', undefined],
				['GET', '/tetatet/soundboard/channels/123/picker', undefined],
			] as const) {
				const response = await harness.requestJson({method, path, body, headers});
				expect(response.status).toBe(404);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
			}
			const response = await harness.requestJson({
				method: 'POST',
				path: '/tetatet/soundboard/@me/sounds',
				body: {audio: 'a'.repeat(720001)},
				headers,
			});
			expect(response.status).toBe(413);
		} finally {
			await harness.shutdown();
		}
	});
});
