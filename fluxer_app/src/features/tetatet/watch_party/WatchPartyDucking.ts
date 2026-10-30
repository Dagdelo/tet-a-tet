// SPDX-License-Identifier: AGPL-3.0-or-later

export const DUCK_VOLUME_RATIO = 0.35;
export const DUCK_RELEASE_MS = 600;

export type DuckTarget = 'duck' | 'normal';

export interface VolumeControl {
	getVolume(): number;
	setVolume(volume: number): void;
}

export function remoteSpeakers(speakers: Iterable<string>, localIdentity: string | null): Set<string> {
	const result = new Set<string>();
	for (const identity of speakers) if (identity !== localIdentity) result.add(identity);
	return result;
}

// Decides when to duck. `update` returns the target and, while a release is pending, when to
// call it again.
export class DuckingDecider {
	private lastSpeechAt: number | null = null;
	private target: DuckTarget = 'normal';

	update(
		remoteSpeakers: ReadonlySet<string>,
		enabled: boolean,
		now: number,
	): {target: DuckTarget; recheckAt: number | null} {
		if (!enabled) {
			this.lastSpeechAt = null;
			this.target = 'normal';
			return {target: this.target, recheckAt: null};
		}
		if (remoteSpeakers.size > 0) {
			this.lastSpeechAt = now;
			this.target = 'duck';
			return {target: this.target, recheckAt: null};
		}
		if (this.target === 'duck' && this.lastSpeechAt !== null) {
			const releaseAt = this.lastSpeechAt + DUCK_RELEASE_MS;
			if (now < releaseAt) return {target: 'duck', recheckAt: releaseAt};
		}
		this.target = 'normal';
		this.lastSpeechAt = null;
		return {target: this.target, recheckAt: null};
	}
}

// Lowers and restores the player volume. Restores only if the user hasn't changed it meanwhile.
export class VolumeDucker {
	private base: number | null = null;
	private applied: number | null = null;

	get isDucked(): boolean {
		return this.applied !== null;
	}

	apply(player: VolumeControl, target: DuckTarget): void {
		if (target === 'duck') {
			if (this.applied !== null) return;
			const base = player.getVolume();
			const ducked = Math.round(base * DUCK_VOLUME_RATIO);
			this.base = base;
			this.applied = ducked;
			player.setVolume(ducked);
			return;
		}
		if (this.applied === null || this.base === null) return;
		if (player.getVolume() === this.applied) player.setVolume(this.base);
		this.applied = null;
		this.base = null;
	}

	// The player went away; forget what we set on it.
	forget(): void {
		this.applied = null;
		this.base = null;
	}
}
