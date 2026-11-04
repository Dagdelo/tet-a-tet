// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {fetchSoundboardMe} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardLibrary from '@app/features/tetatet/soundboard/state/SoundboardLibrary';

class SoundboardServerClock {
	private offset = 0;
	private bestRtt = Number.POSITIVE_INFINITY;
	private sampled = false;
	private inflight: Promise<boolean> | null = null;
	private generation = 0;

	sample(serverTimeMs: number, t0Ms: number, t1Ms: number): void {
		const rtt = t1Ms - t0Ms;
		if (rtt < 0 || rtt >= this.bestRtt) return;
		this.bestRtt = rtt;
		this.offset = serverTimeMs - (t0Ms + t1Ms) / 2;
		this.sampled = true;
	}

	serverNow(): number {
		return Date.now() + (this.sampled ? this.offset : 0);
	}

	hasSample(): boolean {
		return this.sampled;
	}

	ensureSample(): Promise<boolean> {
		if (this.sampled) return Promise.resolve(true);
		if (this.inflight) return this.inflight;
		const generation = this.generation;
		const request = (async () => {
			try {
				const t0 = Date.now();
				const me = await fetchSoundboardMe();
				if (generation !== this.generation) return false;
				this.sample(me.server_time, t0, Date.now());
				SoundboardLibrary.applyMe(me);
			} catch {
				// A failed sample is not remembered; the next caller retries.
			} finally {
				if (generation === this.generation) this.inflight = null;
			}
			return generation === this.generation && this.sampled;
		})();
		this.inflight = request;
		return request;
	}

	reset(): void {
		this.offset = 0;
		this.bestRtt = Number.POSITIVE_INFINITY;
		this.sampled = false;
		this.inflight = null;
		this.generation += 1;
	}
}

const soundboardServerClock = new SoundboardServerClock();

ResettableStates.register(soundboardServerClock, () => soundboardServerClock.reset());

export default soundboardServerClock;
