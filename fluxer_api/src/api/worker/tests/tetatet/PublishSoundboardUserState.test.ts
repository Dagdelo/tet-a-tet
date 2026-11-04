// SPDX-License-Identifier: AGPL-3.0-or-later
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {SoundboardReferenceRepository} from '@app/api/tetatet/soundboard/SoundboardReferenceRepository';
import {registerSoundboardRoutes} from '@app/api/tetatet/soundboard/SoundboardRoutes';
import {setupSoundboardGuild} from '@app/api/tetatet/soundboard/testing/SoundboardGuildFixtures';
import {
	installSoundboardTestServices,
	resetSoundboardTestServices,
} from '@app/api/tetatet/soundboard/testing/SoundboardTestServices';
import publish from '@app/api/worker/tasks/tetatet/PublishSoundboardUserState';
import {validateLaneCompleteness} from '@app/api/worker/WorkerLaneConfig';
import {workerTasks} from '@app/api/worker/WorkerTaskRegistry';
import {JobFailedError, type WorkerTaskHelpers} from '@pkgs/worker/src/contracts/WorkerTask';
import {describe, expect, it, vi} from 'vitest';

describe('soundboard state retry worker', () => {
	it('rejects malformed payloads and is registered in a lane', async () => {
		await expect(publish({user_id: 'invalid'}, {} as WorkerTaskHelpers)).rejects.toBeInstanceOf(JobFailedError);
		expect(() => validateLaneCompleteness(workerTasks)).not.toThrow();
	});
	it('rethrows dispatch failures and publishes the latest state on every retry', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {plain} = await setupSoundboardGuild(harness);
			const dispatch = vi.spyOn(getGatewayService(), 'dispatchPresence').mockRejectedValueOnce(new Error('offline'));
			const payload = {user_id: plain.userId};
			await expect(publish(payload, {} as WorkerTaskHelpers)).rejects.toThrow('offline');
			await new SoundboardReferenceRepository().patchVolume(BigInt(plain.userId), 150, new Date());
			await publish(payload, {} as WorkerTaskHelpers);
			await publish(payload, {} as WorkerTaskHelpers);
			expect(dispatch).toHaveBeenCalledTimes(3);
			expect(dispatch.mock.calls[1][0].data).toMatchObject({volume: 150, revision: 2});
			expect(dispatch.mock.calls[2][0].data).toMatchObject({volume: 150, revision: 3});
			expect((await deps.kv.getUserRevision(plain.userId)).revision).toBe(3);
		} finally {
			vi.restoreAllMocks();
			resetSoundboardTestServices();
			await harness.shutdown();
		}
	});
});
