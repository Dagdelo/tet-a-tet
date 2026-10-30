// SPDX-License-Identifier: AGPL-3.0-or-later

import {PlayerState, type WatchPartyPlayer} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import {
	ECHO_SUPPRESS_MS,
	expectedPosition,
	FollowerLoop,
	HostLoop,
	STALL_BACKOFF_MS,
	type Timeline,
} from '@app/features/tetatet/watch_party/WatchPartySync';
import {beforeEach, describe, expect, it} from 'vitest';

const VIDEO = 'dQw4w9WgXcQ';
const OTHER = 'aaaaaaaaaaa';

class FakePlayer implements WatchPartyPlayer {
	state: number = PlayerState.CUED;
	time = 0;
	rate = 1;
	rates: Array<number> = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
	videoId: string | null = VIDEO;
	duration = 600;
	volume = 100;
	loaded = 0.5;
	calls: Array<string> = [];

	advance(ms: number): void {
		if (this.state === PlayerState.PLAYING) this.time += (this.rate * ms) / 1000;
	}
	getPlayerState(): number {
		return this.state;
	}
	getCurrentTime(): number {
		return this.time;
	}
	getDuration(): number {
		return this.duration;
	}
	getPlaybackRate(): number {
		return this.rate;
	}
	getAvailablePlaybackRates(): ReadonlyArray<number> {
		return this.rates;
	}
	getVideoId(): string | null {
		return this.videoId;
	}
	play(): void {
		this.calls.push('play');
		this.state = PlayerState.PLAYING;
	}
	pause(): void {
		this.calls.push('pause');
		this.state = PlayerState.PAUSED;
	}
	seekTo(seconds: number): void {
		this.calls.push(`seek:${seconds.toFixed(2)}`);
		this.time = seconds;
	}
	loadVideo(videoId: string, startSeconds: number): void {
		this.calls.push(`load:${videoId}@${startSeconds.toFixed(2)}`);
		this.videoId = videoId;
		this.time = startSeconds;
		this.rate = 1;
		this.state = PlayerState.BUFFERING;
	}
	cueVideo(videoId: string, startSeconds: number): void {
		this.calls.push(`cue:${videoId}@${startSeconds.toFixed(2)}`);
		this.videoId = videoId;
		this.time = startSeconds;
		this.rate = 1;
		this.state = PlayerState.CUED;
	}
	setPlaybackRate(rate: number): void {
		this.calls.push(`rate:${rate}`);
		this.rate = rate;
	}
	getVolume(): number {
		return this.volume;
	}
	setVolume(volume: number): void {
		this.volume = volume;
	}
	getVideoLoadedFraction(): number {
		return this.loaded;
	}
	setCaptions(enabled: boolean): boolean {
		this.calls.push(`captions:${enabled}`);
		return true;
	}
}

function timeline(overrides: Partial<Timeline> = {}): Timeline {
	return {videoId: VIDEO, playing: true, position: 10, rate: 1, anchor: 0, ...overrides};
}

describe('expectedPosition', () => {
	it('extrapolates while playing, with the rate', () => {
		expect(expectedPosition(timeline(), 2000)).toBe(12);
		expect(expectedPosition(timeline({rate: 2}), 2000)).toBe(14);
		expect(expectedPosition(timeline({rate: 0.5}), 2000)).toBe(11);
	});

	it('stays put while paused', () => {
		expect(expectedPosition(timeline({playing: false}), 5000)).toBe(10);
	});
});

describe('HostLoop', () => {
	let player: FakePlayer;
	let loop: HostLoop;

	beforeEach(() => {
		player = new FakePlayer();
		player.state = PlayerState.PLAYING;
		player.time = 10;
		loop = new HostLoop();
	});

	it('broadcasts when play state changes', () => {
		const sample = loop.sample(player, timeline({playing: false}), 0);
		expect(sample).toMatchObject({broadcast: true, timeline: {playing: true, position: 10}});
	});

	it('does not broadcast smooth playback', () => {
		const t = timeline();
		const first = loop.sample(player, t, 0);
		expect(first?.broadcast).toBe(false);
		player.advance(500);
		const second = loop.sample(player, first?.timeline ?? t, 500);
		expect(second?.broadcast).toBe(false);
	});

	it('detects a small seek against the previous sample', () => {
		let t = timeline();
		t = loop.sample(player, t, 0)?.timeline ?? t;
		player.advance(500);
		player.time += 1;
		const sample = loop.sample(player, t, 500);
		expect(sample?.broadcast).toBe(true);
		expect(sample?.timeline.position).toBeCloseTo(11.5);
	});

	it('does not treat buffering as a seek, but reports the gap after it', () => {
		let t = timeline();
		t = loop.sample(player, t, 0)?.timeline ?? t;
		player.state = PlayerState.BUFFERING;
		expect(loop.sample(player, t, 500)).toBeNull();
		expect(loop.sample(player, t, 1000)).toBeNull();
		player.state = PlayerState.PLAYING;
		player.advance(500);
		const sample = loop.sample(player, t, 1500);
		expect(sample?.broadcast).toBe(true);
		expect(sample?.timeline.position).toBeCloseTo(10.5);
	});

	it('skips unstarted and cued players', () => {
		player.state = PlayerState.UNSTARTED;
		expect(loop.sample(player, timeline(), 0)).toBeNull();
		player.state = PlayerState.CUED;
		expect(loop.sample(player, timeline(), 0)).toBeNull();
	});

	it('skips samples inside the echo window', () => {
		loop.command(0);
		expect(loop.sample(player, timeline({playing: false}), ECHO_SUPPRESS_MS - 1)).toBeNull();
		expect(loop.sample(player, timeline({playing: false}), ECHO_SUPPRESS_MS)?.broadcast).toBe(true);
	});

	it('broadcasts rate changes and video changes', () => {
		player.rate = 2;
		expect(loop.sample(player, timeline(), 0)).toMatchObject({broadcast: true, timeline: {rate: 2}});
		player.videoId = OTHER;
		expect(loop.sample(player, timeline({rate: 2}), 500)).toMatchObject({broadcast: true, videoChanged: true});
	});

	it('keeps the host paused after a video change', () => {
		const paused = timeline({videoId: OTHER, playing: false, position: 5, anchor: 0});
		loop.changeVideo(player, OTHER, 5, 0);
		expect(player.calls).toEqual(['cue:aaaaaaaaaaa@5.00']);
		expect(player.state).toBe(PlayerState.CUED);
		expect(loop.sample(player, paused, ECHO_SUPPRESS_MS - 1)).toBeNull();
		expect(loop.sample(player, paused, ECHO_SUPPRESS_MS + 500)).toBeNull();
		player.state = PlayerState.PLAYING;
		expect(loop.sample(player, paused, ECHO_SUPPRESS_MS + 1000)).toMatchObject({
			broadcast: true,
			timeline: {playing: true},
		});
	});

	it('turns an ended video into a pause at the end', () => {
		player.state = PlayerState.ENDED;
		player.time = 600;
		expect(loop.sample(player, timeline(), 0)).toMatchObject({
			broadcast: true,
			ended: true,
			timeline: {playing: false, position: 600},
		});
		expect(loop.sample(player, timeline({playing: false, position: 600}), 500)).toMatchObject({
			broadcast: false,
			ended: true,
		});
	});

	it('does not broadcast the hold pause, and reads a play during a hold as a play', () => {
		const held = timeline({playing: false, position: 10});
		player.pause();
		loop.command(0);
		expect(loop.sample(player, held, ECHO_SUPPRESS_MS - 1)).toBeNull();
		expect(loop.sample(player, held, ECHO_SUPPRESS_MS)).toMatchObject({broadcast: false, ended: false});
		player.state = PlayerState.PLAYING;
		expect(loop.sample(player, held, ECHO_SUPPRESS_MS + 500)).toMatchObject({
			broadcast: true,
			timeline: {playing: true},
		});
	});

	describe('syncPlayer', () => {
		it('seeks and plays a player that attaches while the timeline plays', () => {
			player.state = PlayerState.CUED;
			loop.syncPlayer(player, timeline(), 1000, true);
			expect(player.calls).toEqual(['seek:11.00', 'play']);
			expect(loop.sample(player, timeline(), 1000 + ECHO_SUPPRESS_MS - 1)).toBeNull();
		});

		it('does not start a player that is under half visible', () => {
			loop.syncPlayer(player, timeline(), 1000, false);
			expect(player.calls).toEqual(['seek:11.00', 'pause']);
		});

		it('loads the timeline video when the player has another one', () => {
			player.videoId = OTHER;
			loop.syncPlayer(player, timeline(), 1000, true);
			expect(player.calls).toEqual([`load:${VIDEO}@11.00`]);
			player.videoId = OTHER;
			player.calls = [];
			loop.syncPlayer(player, timeline(), 1000, false);
			expect(player.calls).toEqual([`cue:${VIDEO}@11.00`]);
		});
	});
});

describe('FollowerLoop', () => {
	let player: FakePlayer;
	let loop: FollowerLoop;

	beforeEach(() => {
		player = new FakePlayer();
		loop = new FollowerLoop();
	});

	it('joins by seeking and playing inside the tap', () => {
		loop.join(player, timeline(), 1000);
		expect(player.calls).toEqual(['seek:11.25', 'play']);
	});

	it('joins a paused session without playing', () => {
		loop.join(player, timeline({playing: false}), 1000);
		expect(player.calls).toEqual(['seek:10.00', 'pause']);
	});

	it('seeks when playing drift is over 0.9 s, with the lead', () => {
		player.state = PlayerState.PLAYING;
		player.time = 11.95;
		loop.tick(player, timeline(), 1000);
		expect(player.calls).toEqual(['seek:11.25']);
		player.calls = [];
		player.time = 12.8;
		loop.tick(player, timeline(), 2000 + ECHO_SUPPRESS_MS);
		expect(player.calls).toEqual([]);
	});

	it('leaves small playing drift alone', () => {
		player.state = PlayerState.PLAYING;
		player.time = 11.85;
		loop.tick(player, timeline(), 1000);
		expect(player.calls).toEqual([]);
	});

	it('pauses and seeks past 0.6 s while the host is paused', () => {
		player.state = PlayerState.PLAYING;
		player.time = 10.7;
		loop.tick(player, timeline({playing: false}), 1000);
		expect(player.calls).toEqual(['pause', 'seek:10.00']);
	});

	it('pauses without seeking under 0.6 s', () => {
		player.state = PlayerState.PLAYING;
		player.time = 10.5;
		loop.tick(player, timeline({playing: false}), 1000);
		expect(player.calls).toEqual(['pause']);
	});

	it('starts playback when the host plays', () => {
		player.state = PlayerState.PAUSED;
		player.time = 11;
		loop.tick(player, timeline(), 1000);
		expect(player.calls).toEqual(['play']);
	});

	it('does nothing while its own player buffers', () => {
		player.state = PlayerState.BUFFERING;
		player.time = 0;
		loop.tick(player, timeline(), 5000);
		expect(player.calls).toEqual([]);
	});

	it('cues a new video while paused and loads it while playing', () => {
		player.videoId = OTHER;
		loop.tick(player, timeline({playing: false}), 0);
		expect(player.calls).toEqual(['cue:dQw4w9WgXcQ@10.00']);
		player.videoId = OTHER;
		player.calls = [];
		loop.tick(player, timeline(), 1000);
		expect(player.calls).toEqual(['load:dQw4w9WgXcQ@11.00']);
	});

	it('applies the playback rate after a load and in the extrapolation', () => {
		player.state = PlayerState.PLAYING;
		player.time = 14;
		loop.tick(player, timeline({rate: 2}), 2000);
		expect(player.calls).toEqual(['rate:2']);
	});

	it('detaches when the rate is not available', () => {
		player.state = PlayerState.PLAYING;
		player.rates = [1];
		expect(loop.tick(player, timeline({rate: 2}), 0)).toBe('detached');
	});

	it('backs off after two seeks that do not take, doubling', () => {
		player.state = PlayerState.PLAYING;
		const t = timeline({position: 100});
		player.time = 0;
		const seeksAt = (now: number) => {
			player.calls = [];
			player.time = 0;
			loop.tick(player, t, now);
			return player.calls.length;
		};
		expect(seeksAt(1000)).toBe(1);
		expect(seeksAt(2000)).toBe(1);
		expect(seeksAt(3000)).toBe(0);
		expect(loop.stalledUntil).toBe(3000 + STALL_BACKOFF_MS);
		expect(seeksAt(4000)).toBe(0);
		expect(seeksAt(3000 + STALL_BACKOFF_MS)).toBe(1);
		expect(seeksAt(4000 + STALL_BACKOFF_MS)).toBe(1);
		expect(seeksAt(5000 + STALL_BACKOFF_MS)).toBe(0);
		expect(loop.stalledUntil).toBe(5000 + 3 * STALL_BACKOFF_MS);
	});

	it('resets the back-off once in sync', () => {
		player.state = PlayerState.PLAYING;
		const t = timeline({position: 100, anchor: 0});
		player.time = 0;
		loop.tick(player, t, 1000);
		player.time = 0;
		loop.tick(player, t, 2000);
		player.time = 0;
		loop.tick(player, t, 3000);
		expect(loop.stalledUntil).toBeGreaterThan(0);
		player.time = expectedPosition(t, 9000);
		loop.tick(player, t, 9000);
		expect(loop.stalledUntil).toBe(0);
	});

	describe('seeks that fire no state event', () => {
		it('detaches on a user seek while playing instead of seeking back', () => {
			player.state = PlayerState.PLAYING;
			player.time = 11;
			expect(loop.tick(player, timeline(), 1000)).toBeNull();
			player.advance(1000);
			player.time += 20;
			expect(loop.tick(player, timeline(), 2000)).toBe('detached');
			expect(player.calls).toEqual([]);
		});

		it('detaches on a user seek back while paused', () => {
			player.state = PlayerState.PAUSED;
			player.time = 10;
			const paused = timeline({playing: false});
			expect(loop.tick(player, paused, 1000)).toBeNull();
			player.time = 3;
			expect(loop.tick(player, paused, 2000)).toBe('detached');
			expect(player.calls).toEqual([]);
		});

		it('uses the paused threshold for a small seek while paused', () => {
			player.state = PlayerState.PAUSED;
			player.time = 10;
			const paused = timeline({playing: false});
			loop.tick(player, paused, 1000);
			player.time = 10.75;
			expect(loop.tick(player, paused, 2000)).toBe('detached');
			expect(player.calls).toEqual([]);
		});

		it('keeps correcting drift during smooth playback', () => {
			player.state = PlayerState.PLAYING;
			player.time = 11;
			loop.tick(player, timeline(), 1000);
			player.advance(1000);
			expect(loop.tick(player, timeline(), 2000)).toBeNull();
			player.advance(1000);
			expect(loop.tick(player, timeline({position: 12, anchor: 1000}), 3000)).toBeNull();
			expect(player.calls).toEqual(['seek:14.25']);
		});

		it('does not read a stall as a seek', () => {
			player.state = PlayerState.PLAYING;
			player.time = 11;
			loop.tick(player, timeline(), 1000);
			player.state = PlayerState.BUFFERING;
			expect(loop.tick(player, timeline(), 2000)).toBeNull();
			player.state = PlayerState.PLAYING;
			expect(loop.tick(player, timeline(), 3000)).toBeNull();
			expect(player.calls).toEqual(['seek:13.25']);
		});

		it('does not read a buffering event between ticks as a seek', () => {
			player.state = PlayerState.PLAYING;
			player.time = 11;
			loop.tick(player, timeline(), 1000);
			loop.onPlayerState(PlayerState.BUFFERING, 11, timeline(), 1200);
			expect(loop.onPlayerState(PlayerState.PLAYING, 11, timeline(), 1900)).toBeNull();
			expect(loop.tick(player, timeline(), 2000)).toBeNull();
			expect(player.calls).toEqual(['seek:12.25']);
		});

		it('does not read its own seek as a user seek', () => {
			player.state = PlayerState.PLAYING;
			player.time = 13;
			loop.tick(player, timeline(), 1000);
			expect(player.calls).toEqual(['seek:11.25']);
			player.advance(1000);
			expect(loop.tick(player, timeline(), 2000)).toBeNull();
			player.advance(1000);
			expect(loop.tick(player, timeline(), 3000)).toBeNull();
		});
	});

	describe('player events', () => {
		it('ignores events inside the echo window', () => {
			loop.join(player, timeline(), 0);
			expect(loop.onPlayerState(PlayerState.PAUSED, 10, timeline(), ECHO_SUPPRESS_MS - 1)).toBeNull();
		});

		it('detaches on a user pause while the host plays', () => {
			expect(loop.onPlayerState(PlayerState.PAUSED, 10, timeline(), 0)).toBe('detached');
		});

		it('detaches on a user play while the host is paused', () => {
			expect(loop.onPlayerState(PlayerState.PLAYING, 10, timeline({playing: false}), 0)).toBe('detached');
		});

		it('detaches on a user seek forward or back', () => {
			expect(loop.onPlayerState(PlayerState.PLAYING, 30, timeline(), 0)).toBe('detached');
			expect(loop.onPlayerState(PlayerState.PLAYING, 2, timeline(), 0)).toBe('detached');
		});

		it('treats falling behind after buffering as a stall', () => {
			expect(loop.onPlayerState(PlayerState.BUFFERING, 10, timeline(), 0)).toBeNull();
			expect(loop.onPlayerState(PlayerState.PLAYING, 10, timeline(), 3000)).toBeNull();
		});

		it('still sees a long seek back that happened through buffering', () => {
			loop.onPlayerState(PlayerState.BUFFERING, 10, timeline(), 0);
			expect(loop.onPlayerState(PlayerState.PLAYING, 1, timeline(), 300)).toBe('detached');
		});

		it('detaches on a seek while paused', () => {
			expect(loop.onPlayerState(PlayerState.PAUSED, 40, timeline({playing: false}), 0)).toBe('detached');
			expect(loop.onPlayerState(PlayerState.PAUSED, 10.2, timeline({playing: false}), 0)).toBeNull();
		});
	});

	it('pauses for a hidden page inside the echo window', () => {
		player.state = PlayerState.PLAYING;
		loop.pauseForHidden(player, 0);
		expect(player.calls).toEqual(['pause']);
		expect(loop.onPlayerState(PlayerState.PAUSED, 10, timeline(), 100)).toBeNull();
	});

	describe('during a hold', () => {
		const held = timeline({playing: false, position: 20});

		it('pauses and seeks to the hold position right away, even while buffering', () => {
			player.state = PlayerState.BUFFERING;
			player.time = 21;
			loop.enterHold(player, 20, 0);
			expect(player.calls).toEqual(['pause', 'seek:20.00']);
		});

		it('does not seek when already at the hold position', () => {
			player.state = PlayerState.PLAYING;
			player.time = 20.05;
			loop.enterHold(player, 20, 0);
			expect(player.calls).toEqual(['pause']);
		});

		it('pauses again instead of detaching when the stall clears into PLAYING', () => {
			player.state = PlayerState.BUFFERING;
			player.time = 20;
			loop.enterHold(player, 20, 0);
			loop.onPlayerState(PlayerState.BUFFERING, 20, held, 100);
			expect(loop.onPlayerState(PlayerState.PLAYING, 20, held, 2000, {hold: true})).toBe('resync');
			expect(loop.onPlayerState(PlayerState.PLAYING, 20, held, 200, {hold: true})).toBe('resync');
			player.state = PlayerState.PLAYING;
			player.calls = [];
			expect(loop.tick(player, held, 2000, {hold: true})).toBeNull();
			expect(player.calls).toEqual(['pause']);
			// Without the hold the same event is a detach, as in the MVP.
			expect(loop.onPlayerState(PlayerState.PLAYING, 20, held, 5000)).toBe('detached');
		});

		it('pauses a buffering player in the tick, outside the echo window', () => {
			player.state = PlayerState.BUFFERING;
			player.time = 25;
			loop.tick(player, held, 0, {hold: true});
			expect(player.calls).toEqual(['pause', 'seek:20.00']);
			player.state = PlayerState.BUFFERING;
			player.calls = [];
			loop.tick(player, held, 100, {hold: true});
			expect(player.calls).toEqual([]);
		});

		it('still detaches on a user seek away from the hold position', () => {
			player.state = PlayerState.PAUSED;
			player.time = 20;
			expect(loop.onPlayerState(PlayerState.PAUSED, 45, held, 5000, {hold: true})).toBe('detached');
		});

		it('catches up instead of detaching when the hold pause lands after the hold ended', () => {
			player.state = PlayerState.BUFFERING;
			player.time = 21;
			loop.enterHold(player, 20, 0);
			// The hold times out while the slow player is still seeking; the timeline plays on from 20.
			const resumed = timeline({playing: true, position: 20, anchor: 10000});
			player.state = PlayerState.BUFFERING;
			player.calls = [];
			expect(loop.tick(player, resumed, 11000)).toBeNull();
			expect(player.calls).toEqual([]);
			expect(loop.onPlayerState(PlayerState.PAUSED, 20, resumed, 12000)).toBe('resync');
			player.state = PlayerState.PAUSED;
			player.time = 20;
			expect(loop.tick(player, resumed, 12000)).toBeNull();
			expect(player.calls).toEqual(['seek:22.25', 'play']);
		});

		it('detaches on a user pause once the player played after the hold', () => {
			player.state = PlayerState.PAUSED;
			player.time = 20;
			loop.enterHold(player, 20, 0);
			const resumed = timeline({playing: true, position: 20, anchor: 10000});
			expect(loop.onPlayerState(PlayerState.PLAYING, 21, resumed, 11000)).toBeNull();
			expect(loop.onPlayerState(PlayerState.PAUSED, 20.2, resumed, 11500)).toBe('detached');
		});

		it('starts together from the hold position on resume', () => {
			player.state = PlayerState.PAUSED;
			player.time = 20;
			loop.tick(player, timeline({playing: true, position: 20, anchor: 0}), 0);
			expect(player.calls).toEqual(['play']);
		});
	});
});
