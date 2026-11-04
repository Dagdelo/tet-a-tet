// SPDX-License-Identifier: AGPL-3.0-or-later
import {Logger} from '@app/api/Logger';

export async function fanOut(
	items: Array<string>,
	concurrency = 32,
	deadlineMs = 250,
	task: (id: string) => Promise<void>,
	now: () => number = Date.now,
): Promise<{settled: number; pending: number; settleMs: Record<string, number>}> {
	const start = now();
	let next = 0;
	let settled = 0;
	const settleMs: Record<string, number> = {};
	const workers = Array.from({length: Math.min(concurrency, items.length)}, async () => {
		while (next < items.length) {
			const id = items[next++];
			try {
				await task(id);
			} catch (error) {
				Logger.warn({error, recipient_id: id, settle_ms: now() - start}, 'soundboard dispatch failed');
			}
			const elapsed = now() - start;
			settled++;
			settleMs[id] = elapsed;
			Logger.info({recipient_id: id, settle_ms: elapsed}, 'soundboard recipient settled');
		}
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		Promise.all(workers),
		new Promise<void>((resolve) => {
			timer = setTimeout(resolve, deadlineMs);
		}),
	]);
	if (timer) clearTimeout(timer);
	return {settled, pending: items.length - settled, settleMs: {...settleMs}};
}
