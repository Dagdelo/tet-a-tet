// SPDX-License-Identifier: AGPL-3.0-or-later

import {GEN_MAX_STEP} from '@app/features/tetatet/watch_party/WatchPartyProtocol';

export interface Claim {
	sid: string;
	gen: number;
	host: string;
}

// Plain code-unit order, the same on every client. No localeCompare: it depends on the locale.
export function compareIdentities(a: string, b: string): number {
	if (a === b) return 0;
	return a < b ? -1 : 1;
}

// Positive when `incoming` wins over `current`. Higher gen wins, then the lower host identity,
// then the lower sid. The lower identity wins so that a split election settles on the same
// person the election itself picks.
export function compareClaims(incoming: Claim, current: Claim): number {
	if (incoming.gen !== current.gen) return incoming.gen > current.gen ? 1 : -1;
	const byHost = compareIdentities(incoming.host, current.host);
	if (byHost !== 0) return -byHost;
	return -compareIdentities(incoming.sid, current.sid);
}

export function isGenWithinStep(incomingGen: number, heldGen: number): boolean {
	return incomingGen <= heldGen + GEN_MAX_STEP;
}

export function electHost(
	members: Iterable<string>,
	present: ReadonlySet<string>,
	departed: ReadonlySet<string>,
): string | null {
	let best: string | null = null;
	for (const member of members) {
		if (!present.has(member) || departed.has(member)) continue;
		if (best === null || compareIdentities(member, best) < 0) best = member;
	}
	return best;
}
