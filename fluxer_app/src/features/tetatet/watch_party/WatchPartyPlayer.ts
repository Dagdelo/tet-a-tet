// SPDX-License-Identifier: AGPL-3.0-or-later

// Values of YT.PlayerState.
export const PlayerState = {
	UNSTARTED: -1,
	ENDED: 0,
	PLAYING: 1,
	PAUSED: 2,
	BUFFERING: 3,
	CUED: 5,
} as const;

export interface WatchPartyPlayer {
	getPlayerState(): number;
	getCurrentTime(): number;
	getDuration(): number;
	getPlaybackRate(): number;
	getAvailablePlaybackRates(): ReadonlyArray<number>;
	getVideoId(): string | null;
	play(): void;
	pause(): void;
	seekTo(seconds: number): void;
	loadVideo(videoId: string, startSeconds: number): void;
	cueVideo(videoId: string, startSeconds: number): void;
	setPlaybackRate(rate: number): void;
	getVolume(): number;
	setVolume(volume: number): void;
	// 0 to 1, how much of the video the player has loaded.
	getVideoLoadedFraction(): number;
	// Turns captions on or off on the live player. False when the player has no way to.
	setCaptions(enabled: boolean, languageCode: string): boolean;
}
