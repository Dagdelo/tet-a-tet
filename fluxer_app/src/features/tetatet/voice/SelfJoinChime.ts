// SPDX-License-Identifier: AGPL-3.0-or-later

// The joining participant's own join chime waits for the microphone and output preferences,
// so opening the mic or switching the output device does not cut it off. It plays once per
// join (channel + voice connection id): a reconnect that keeps the connection id stays quiet.
// Only the latest join is kept, because a server move keeps the connection id: moving back to
// a channel is a new join and plays again.

export const LOCAL_AUDIO_READY_TIMEOUT_MS = 5000;

let lastClaimedJoin: string | null = null;

export async function waitForLocalAudioReady(
	ready: Promise<unknown>,
	timeoutMs: number = LOCAL_AUDIO_READY_TIMEOUT_MS,
): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | null = null;
	try {
		await Promise.race([
			ready.then(
				() => undefined,
				() => undefined,
			),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

// Returns true the first time a join is seen. Without a connection id every call counts as a new join.
export function claimSelfJoinChime(channelId: string, connectionId: string | null): boolean {
	if (!connectionId) return true;
	const key = JSON.stringify([channelId, connectionId]);
	if (key === lastClaimedJoin) return false;
	lastClaimedJoin = key;
	return true;
}

export function resetClaimedSelfJoinChimesForTest(): void {
	lastClaimedJoin = null;
}
