// SPDX-License-Identifier: AGPL-3.0-or-later

const MAX_ENTRIES = 512;
const LIFETIME_MS = 60_000;

class SoundboardSeenPlays {
	private seen = new Map<string, number>();

	markSeen(id: string, nowMs: number = Date.now()): void {
		this.seen.delete(id);
		this.seen.set(id, nowMs);
		while (this.seen.size > MAX_ENTRIES) {
			const oldest = this.seen.keys().next();
			if (oldest.done) break;
			this.seen.delete(oldest.value);
		}
	}

	hasSeen(id: string, nowMs: number = Date.now()): boolean {
		const at = this.seen.get(id);
		if (at === undefined) return false;
		if (nowMs - at >= LIFETIME_MS) {
			this.seen.delete(id);
			return false;
		}
		return true;
	}

	reset(): void {
		this.seen.clear();
	}
}

export default new SoundboardSeenPlays();
