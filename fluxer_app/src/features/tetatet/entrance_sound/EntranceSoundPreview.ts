// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ENTRANCE_SOUND_LIMITER_CEILING,
	type RenderedEntranceSound,
	renderEntranceSoundSlice,
} from '@app/features/tetatet/entrance_sound/EntranceSoundGain';
import type {SoundboardPreviewPlayer} from '@app/features/tetatet/soundboard/editor/SoundboardEditorFlow';
import {liveGainRatio, peakOf} from '@app/features/tetatet/soundboard/editor/SoundboardPlayhead';
import type {SoundboardSource} from '@app/features/tetatet/soundboard/editor/SoundboardRender';

const START_POLL_MS = 10;

interface PreviewRequest {
	source: SoundboardSource;
	startSeconds: number;
	endSeconds: number;
	gainDb: number;
}

/**
 * Plays the trimmer selection through the soundboard preview player. Moving the gain slider while it plays
 * changes the player's GainNode and never restarts the clip. The playing clip was rendered at the gain the
 * preview started with, so the live change is the difference from that gain, capped so the peak stays under the
 * limiter ceiling. The next preview and the saved file render the exact result at the new gain.
 */
export class EntranceSoundPreview {
	private player: SoundboardPreviewPlayer | null = null;
	private playing: {gainDb: number; peak: number} | null = null;
	private latestGainDb = 0;
	private token = 0;
	private pollTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly createPlayer: () => SoundboardPreviewPlayer,
		private readonly render: (request: PreviewRequest) => RenderedEntranceSound = renderEntranceSoundSlice,
	) {}

	/** Resolves when the clip ends or is stopped. */
	async play(request: PreviewRequest): Promise<void> {
		this.stop();
		const token = this.token;
		this.latestGainDb = request.gainDb;
		const rendered = this.render(request);
		this.player ??= this.createPlayer();
		this.playing = {gainDb: request.gainDb, peak: peakOf(rendered.samples)};
		this.scheduleGainSync();
		try {
			await this.player.play(rendered.wav);
		} finally {
			if (this.token === token) this.playing = null;
		}
	}

	setGain(gainDb: number): void {
		this.latestGainDb = gainDb;
		this.scheduleGainSync();
	}

	getElapsedSeconds(): number | null {
		return this.player?.getElapsedSeconds() ?? null;
	}

	stop(): void {
		this.token++;
		this.playing = null;
		this.clearPoll();
		this.player?.stop();
	}

	dispose(): void {
		this.stop();
		this.player?.dispose();
		this.player = null;
	}

	private clearPoll(): void {
		if (this.pollTimer !== null) clearTimeout(this.pollTimer);
		this.pollTimer = null;
	}

	/**
	 * The player has no GainNode until it has decoded the clip, so a change made before that waits for it. The
	 * wait ends when the clip starts, stops or finishes, because each of those clears or empties `playing`.
	 */
	private scheduleGainSync(): void {
		this.clearPoll();
		const playing = this.playing;
		const player = this.player;
		if (!playing || !player) return;
		if (player.getElapsedSeconds() === null) {
			this.pollTimer = setTimeout(() => this.scheduleGainSync(), START_POLL_MS);
			return;
		}
		player.setGainRatio(
			liveGainRatio(this.latestGainDb - playing.gainDb, playing.peak, ENTRANCE_SOUND_LIMITER_CEILING),
		);
	}
}
