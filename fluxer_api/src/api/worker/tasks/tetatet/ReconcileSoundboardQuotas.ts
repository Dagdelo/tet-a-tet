// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/api/Logger';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {getSoundboardDeps} from '@app/api/tetatet/soundboard/SoundboardServices';
import type {WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

export async function runReconcileSoundboardQuotas(now = new Date()): Promise<void> {
	const {kv} = getSoundboardDeps();
	const repo = new SoundboardRepository();
	const counts = {set: 0, busy: 0, changed: 0, errors: 0};
	for (const scope of await kv.listQuotaScopes()) {
		try {
			const match = /^user:(\d+)$/.exec(scope);
			if (!match) throw new Error('Invalid soundboard quota scope');
			const version = await kv.getQuotaVersion(scope);
			const rows = await repo.listByOwner('user', BigInt(match[1]));
			const result = await kv.reconcileQuota(
				scope,
				rows.filter((row) => row.state === 'live').length,
				version,
				now.getTime(),
				600_000,
			);
			counts[result]++;
		} catch (err) {
			counts.errors++;
			Logger.error({err, scope}, 'Soundboard quota reconciliation failed');
		}
	}
	Logger.info(counts, 'Soundboard quota reconciliation completed');
}
const reconcile: WorkerTaskHandler = async () => {
	await runReconcileSoundboardQuotas();
};
export default reconcile;
