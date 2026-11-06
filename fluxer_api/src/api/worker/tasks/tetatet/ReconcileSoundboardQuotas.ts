// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/api/Logger';
import {countLiveForQuotaScope, parseQuotaScope} from '@app/api/tetatet/soundboard/SoundboardQuotaScopes';
import {getSoundboardDeps} from '@app/api/tetatet/soundboard/SoundboardServices';
import type {WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

export async function runReconcileSoundboardQuotas(now = new Date()): Promise<void> {
	const {kv} = getSoundboardDeps();
	const counts = {set: 0, busy: 0, changed: 0, errors: 0, unknown: 0, dropped: 0};
	for (const scope of await kv.listQuotaScopes()) {
		try {
			if (parseQuotaScope(scope)?.kind === 'def') {
				await kv.retireQuotaScope(scope);
				counts.dropped++;
				continue;
			}
			const version = await kv.getQuotaVersion(scope);
			const count = await countLiveForQuotaScope(scope);
			if (count === null) {
				counts.unknown++;
				continue;
			}
			const result = await kv.reconcileQuota(scope, count, version, now.getTime(), 600_000);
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
