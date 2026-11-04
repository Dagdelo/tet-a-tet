// SPDX-License-Identifier: AGPL-3.0-or-later
import {publishUserStateOrThrow} from '@app/api/tetatet/soundboard/SoundboardUserStateService';
import {JobFailedError, type WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

const publish: WorkerTaskHandler = async (payload) => {
	if (typeof payload.user_id !== 'string' || !/^\d+$/.test(payload.user_id))
		throw new JobFailedError('Invalid soundboard user state payload');
	await publishUserStateOrThrow(BigInt(payload.user_id));
};
export default publish;
