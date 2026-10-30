// SPDX-License-Identifier: AGPL-3.0-or-later

export const YOUTUBE_IFRAME_API_URL = 'https://www.youtube.com/iframe_api';
export const YOUTUBE_PLAYER_HOST = 'https://www.youtube-nocookie.com';
const LOAD_TIMEOUT_MS = 20_000;

export interface YTPlayerEvent<T = unknown> {
	target: YTPlayer;
	data: T;
}

export interface YTPlayer {
	playVideo(): void;
	pauseVideo(): void;
	seekTo(seconds: number, allowSeekAhead: boolean): void;
	loadVideoById(options: {videoId: string; startSeconds?: number}): void;
	cueVideoById(options: {videoId: string; startSeconds?: number}): void;
	getPlayerState(): number;
	getCurrentTime(): number;
	getDuration(): number;
	getPlaybackRate(): number;
	setPlaybackRate(rate: number): void;
	getAvailablePlaybackRates(): Array<number>;
	getVolume(): number;
	setVolume(volume: number): void;
	getVideoUrl(): string;
	getVideoLoadedFraction(): number;
	getIframe(): HTMLIFrameElement;
	destroy(): void;
	// Not in the IFrame API reference. The adapter checks for them before each use.
	loadModule?: (module: string) => void;
	unloadModule?: (module: string) => void;
	setOption?: (module: string, option: string, value: unknown) => void;
}

export interface YTPlayerOptions {
	host: string;
	videoId: string;
	width?: string | number;
	height?: string | number;
	playerVars: Record<string, string | number>;
	events: {
		onReady?: (event: YTPlayerEvent) => void;
		onStateChange?: (event: YTPlayerEvent<number>) => void;
		onPlaybackRateChange?: (event: YTPlayerEvent<number>) => void;
		onError?: (event: YTPlayerEvent<number>) => void;
		onAutoplayBlocked?: (event: YTPlayerEvent) => void;
		onApiChange?: (event: YTPlayerEvent) => void;
	};
}

export interface YTNamespace {
	Player: new (element: HTMLElement, options: YTPlayerOptions) => YTPlayer;
}

interface YouTubeWindow extends Window {
	YT?: Partial<YTNamespace>;
	onYouTubeIframeAPIReady?: () => void;
}

let pending: Promise<YTNamespace> | null = null;

function readyNamespace(win: YouTubeWindow): YTNamespace | null {
	return typeof win.YT?.Player === 'function' ? (win.YT as YTNamespace) : null;
}

// Loads the IFrame API once. Call it only after the user agreed to YouTube's terms.
export function loadYouTubeIframeApi(): Promise<YTNamespace> {
	const win = window as YouTubeWindow;
	const ready = readyNamespace(win);
	if (ready) return Promise.resolve(ready);
	if (pending) return pending;
	pending = new Promise<YTNamespace>((resolve, reject) => {
		const previous = win.onYouTubeIframeAPIReady;
		const timeout = window.setTimeout(() => fail(new Error('YouTube IFrame API timed out')), LOAD_TIMEOUT_MS);
		const fail = (error: Error) => {
			window.clearTimeout(timeout);
			pending = null;
			script.remove();
			reject(error);
		};
		win.onYouTubeIframeAPIReady = () => {
			previous?.();
			window.clearTimeout(timeout);
			const namespace = readyNamespace(win);
			if (namespace) resolve(namespace);
			else fail(new Error('YouTube IFrame API loaded without YT.Player'));
		};
		const script = document.createElement('script');
		script.src = YOUTUBE_IFRAME_API_URL;
		script.async = true;
		script.onerror = () => fail(new Error('YouTube IFrame API failed to load'));
		document.head.appendChild(script);
	});
	return pending;
}
