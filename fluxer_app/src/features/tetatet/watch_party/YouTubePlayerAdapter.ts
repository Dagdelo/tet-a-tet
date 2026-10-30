// SPDX-License-Identifier: AGPL-3.0-or-later

import {parseYouTubeLink} from '@app/features/tetatet/watch_party/WatchPartyLink';
import type {WatchPartyPlayer} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import {
	loadYouTubeIframeApi,
	YOUTUBE_PLAYER_HOST,
	type YTPlayer,
} from '@app/features/tetatet/watch_party/YouTubeIframeApi';

// After a load or cue the player's URL lags behind for a moment; trust the request meanwhile.
const REQUESTED_VIDEO_TRUST_MS = 3000;

export interface YouTubePlayerEvents {
	onReady: (player: YouTubePlayerAdapter) => void;
	onStateChange: (state: number) => void;
	onPlaybackRateChange: () => void;
	onError: (code: number) => void;
	onAutoplayBlocked: () => void;
	onApiChange: () => void;
}

export interface YouTubePlayerOptions {
	videoId: string;
	startSeconds: number;
	ariaLabel: string;
	// Extra player parameters, such as the captions fallback. Only read at creation.
	playerVars?: Record<string, string | number>;
	events: YouTubePlayerEvents;
}

export class YouTubePlayerAdapter implements WatchPartyPlayer {
	private requestedVideoId: string;
	private requestedAt: number;
	private destroyed = false;

	private constructor(
		private readonly player: YTPlayer,
		videoId: string,
	) {
		this.requestedVideoId = videoId;
		this.requestedAt = Date.now();
	}

	// Replaces `element` with the player iframe. Resolves once the player is created; the
	// `onReady` event follows when it can take commands.
	static async create(element: HTMLElement, options: YouTubePlayerOptions): Promise<YouTubePlayerAdapter> {
		const YT = await loadYouTubeIframeApi();
		const origin = window.location.origin;
		const playerVars: Record<string, string | number> = {
			...options.playerVars,
			enablejsapi: 1,
			playsinline: 1,
			start: Math.floor(options.startSeconds),
		};
		if (/^https?:\/\//.test(origin)) playerVars.origin = origin;
		let adapter: YouTubePlayerAdapter | null = null;
		const player = new YT.Player(element, {
			host: YOUTUBE_PLAYER_HOST,
			videoId: options.videoId,
			width: '100%',
			height: '100%',
			playerVars,
			events: {
				onReady: (event) => {
					if (!adapter || adapter.destroyed) return;
					event.target.getIframe().setAttribute('aria-label', options.ariaLabel);
					options.events.onReady(adapter);
				},
				onStateChange: (event) => {
					if (adapter && !adapter.destroyed) options.events.onStateChange(event.data);
				},
				onPlaybackRateChange: () => {
					if (adapter && !adapter.destroyed) options.events.onPlaybackRateChange();
				},
				onError: (event) => {
					if (adapter && !adapter.destroyed) options.events.onError(event.data);
				},
				onAutoplayBlocked: () => {
					if (adapter && !adapter.destroyed) options.events.onAutoplayBlocked();
				},
				onApiChange: () => {
					if (adapter && !adapter.destroyed) options.events.onApiChange();
				},
			},
		});
		adapter = new YouTubePlayerAdapter(player, options.videoId);
		return adapter;
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		try {
			this.player.destroy();
		} catch {}
	}

	getPlayerState(): number {
		return this.player.getPlayerState();
	}
	getCurrentTime(): number {
		return this.player.getCurrentTime();
	}
	getDuration(): number {
		return this.player.getDuration();
	}
	getPlaybackRate(): number {
		return this.player.getPlaybackRate();
	}
	getAvailablePlaybackRates(): ReadonlyArray<number> {
		return this.player.getAvailablePlaybackRates();
	}
	getVideoId(): string | null {
		if (Date.now() - this.requestedAt < REQUESTED_VIDEO_TRUST_MS) return this.requestedVideoId;
		let url = '';
		try {
			url = this.player.getVideoUrl();
		} catch {}
		return parseYouTubeLink(url)?.videoId ?? this.requestedVideoId;
	}
	play(): void {
		this.player.playVideo();
	}
	pause(): void {
		this.player.pauseVideo();
	}
	seekTo(seconds: number): void {
		this.player.seekTo(seconds, true);
	}
	loadVideo(videoId: string, startSeconds: number): void {
		this.request(videoId);
		this.player.loadVideoById({videoId, startSeconds});
	}
	cueVideo(videoId: string, startSeconds: number): void {
		this.request(videoId);
		this.player.cueVideoById({videoId, startSeconds});
	}
	setPlaybackRate(rate: number): void {
		this.player.setPlaybackRate(rate);
	}
	getVolume(): number {
		return this.player.getVolume();
	}
	setVolume(volume: number): void {
		this.player.setVolume(volume);
	}
	getVideoLoadedFraction(): number {
		return this.player.getVideoLoadedFraction();
	}
	// The captions module calls aren't in the IFrame API reference, so each one is checked
	// and guarded. False means the player offers no way to do it.
	setCaptions(enabled: boolean, languageCode: string): boolean {
		const {loadModule, unloadModule, setOption} = this.player;
		if (typeof loadModule !== 'function' || typeof unloadModule !== 'function' || typeof setOption !== 'function') {
			return false;
		}
		try {
			if (enabled) {
				loadModule.call(this.player, 'captions');
				setOption.call(this.player, 'captions', 'track', {languageCode});
			} else {
				unloadModule.call(this.player, 'captions');
			}
			return true;
		} catch {
			return false;
		}
	}

	private request(videoId: string): void {
		this.requestedVideoId = videoId;
		this.requestedAt = Date.now();
	}
}
