// SPDX-License-Identifier: AGPL-3.0-or-later

export function p95(values) {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

export function spread(values) {
	return values.length ? Math.max(...values) - Math.min(...values) : null;
}

// Each run contains one issued_at and the rows received for one play.
export function summarize(runs) {
	const received = [];
	const ready = [];
	const skews = [];
	for (const run of runs) {
		for (const row of run.rows) {
			received.push(row.receive_ms - run.issued_at);
			if (row.ready_ms !== null) ready.push(row.ready_ms - run.issued_at);
		}
		const times = run.rows.filter((row) => row.ready_ms !== null).map((row) => row.ready_ms);
		if (times.length === run.rows.length && times.length) skews.push(spread(times));
	}
	return {
		plays: runs.length,
		rows: received.length,
		ready_rows: ready.length,
		receive_from_issued_p95_ms: p95(received),
		ready_from_issued_p95_ms: p95(ready),
		bot_ready_spread_p95_ms: p95(skews),
	};
}
