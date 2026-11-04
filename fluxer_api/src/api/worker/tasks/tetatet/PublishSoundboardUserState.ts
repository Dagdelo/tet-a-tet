// SPDX-License-Identifier: AGPL-3.0-or-later
import {
	type AccountWriteFence,
	openAccountWriteFence,
	settleIfAccountClosed,
} from '@app/api/tetatet/soundboard/SoundboardAccountDeletion';
import {SoundboardError} from '@app/api/tetatet/soundboard/SoundboardErrors';
import {publishUserStateOrThrow} from '@app/api/tetatet/soundboard/SoundboardUserStateService';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {JobFailedError, type WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

const publish: WorkerTaskHandler = async (payload) => {
	if (typeof payload.user_id !== 'string' || !/^\d+$/.test(payload.user_id))
		throw new JobFailedError('Invalid soundboard user state payload');
	const userId = BigInt(payload.user_id);
	let fence: AccountWriteFence;
	try {
		fence = await openAccountWriteFence(userId);
	} catch (error) {
		if (error instanceof SoundboardError && error.code === SoundboardErrorCodes.DISABLED) {
			await settleIfAccountClosed(userId);
			return;
		}
		throw error;
	}
	await publishUserStateOrThrow(userId, fence);
	await settleIfAccountClosed(userId);
};
export default publish;
