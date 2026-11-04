// SPDX-License-Identifier: AGPL-3.0-or-later
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {fanOut} from '../SoundboardFanout';

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});
describe('fan out', () => {
	it('runs every task once with at most 32 in flight', async () => {
		let active = 0,
			max = 0;
		const seen: Array<string> = [];
		const result = await fanOut(
			Array.from({length: 50}, (_, i) => String(i)),
			32,
			250,
			async (id) => {
				active++;
				max = Math.max(active, max);
				seen.push(id);
				await Promise.resolve();
				active--;
			},
		);
		expect(max).toBe(32);
		expect(new Set(seen).size).toBe(50);
		expect(result.settled).toBe(50);
	});
	it('returns at the deadline and logs failures', async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(sharedTestLogger, 'warn');
		const promise = fanOut(['hang', 'fail'], 32, 250, async (id) => {
			if (id === 'hang') await new Promise(() => {});
			else throw new Error('failure');
		});
		await vi.advanceTimersByTimeAsync(250);
		expect(await promise).toMatchObject({settled: 1, pending: 1});
		expect(warn).toHaveBeenCalledOnce();
	});
});
