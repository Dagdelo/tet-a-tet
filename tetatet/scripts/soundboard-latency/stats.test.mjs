// SPDX-License-Identifier: AGPL-3.0-or-later

import assert from 'node:assert/strict';
import test from 'node:test';
import {p95, spread, summarize} from './stats.mjs';

test('p95 uses nearest rank without changing the input', () => {
	const values = Array.from({length: 20}, (_, i) => 20 - i);
	assert.equal(p95(values), 19);
	assert.equal(values[0], 20);
	assert.equal(p95([]), null);
});

test('spread handles unsorted, single and empty samples', () => {
	assert.equal(spread([10, -2, 4]), 12);
	assert.equal(spread([7]), 0);
	assert.equal(spread([]), null);
});

test('summarize groups play skew and excludes failed fetches', () => {
	assert.deepEqual(
		summarize([
			{
				issued_at: 100,
				rows: [
					{receive_ms: 110, ready_ms: 120},
					{receive_ms: 115, ready_ms: 135},
				],
			},
			{issued_at: 200, rows: [{receive_ms: 220, ready_ms: null}]},
		]),
		{
			plays: 2,
			rows: 3,
			ready_rows: 2,
			receive_from_issued_p95_ms: 20,
			ready_from_issued_p95_ms: 35,
			bot_ready_spread_p95_ms: 15,
		},
	);
	assert.equal(summarize([]).bot_ready_spread_p95_ms, null);
});
