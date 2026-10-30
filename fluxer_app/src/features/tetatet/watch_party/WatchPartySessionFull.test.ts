// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	CONTROL_REQUEST_COOLDOWN_MS,
	CONTROL_REQUEST_TTL_MS,
} from '@app/features/tetatet/watch_party/WatchPartyControlRequests';
import {
	BUFFER_REPORT_DELAY_MS,
	type BufferSample,
	HOLD_MAX_MS,
	HOLD_MIN_MS,
} from '@app/features/tetatet/watch_party/WatchPartyHold';
import {PlayerState} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import type {StateMessage, WatchPartyMessage} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {
	AUTOPLAY_DELAY_MS,
	QUEUE_ADD_MIN_MS,
	QUEUE_RESYNC_MIN_MS,
} from '@app/features/tetatet/watch_party/WatchPartyQueue';
import {type Outgoing, WatchPartySession} from '@app/features/tetatet/watch_party/WatchPartySession';
import {HEARTBEAT_MS, type HostSample, type Timeline} from '@app/features/tetatet/watch_party/WatchPartySync';
import {beforeEach, describe, expect, it} from 'vitest';

const A = 'user_1_a';
const B = 'user_2_b';
const B2 = 'user_2_phone';
const C = 'user_3_c';
const VIDEO = 'dQw4w9WgXcQ';
const V1 = 'v1111111111';
const V2 = 'v2222222222';
const V3 = 'v3333333333';

class Clock {
	value = 1_000_000;
	now = () => this.value;
	advance(ms: number): void {
		this.value += ms;
	}
}

let sidCounter = 0;
function nextSid(): string {
	sidCounter += 1;
	return `F${String(sidCounter).padStart(15, '0')}`;
}

function types(out: Array<Outgoing>): Array<string> {
	return out.map(({message, to}) => (to ? `${message.type}>${to}` : message.type));
}

function find<T extends WatchPartyMessage['type']>(
	out: Array<Outgoing>,
	type: T,
): Extract<WatchPartyMessage, {type: T}> | undefined {
	return out.find(({message}) => message.type === type)?.message as Extract<WatchPartyMessage, {type: T}> | undefined;
}

function deliver(from: WatchPartySession, out: Array<Outgoing>, to: Array<WatchPartySession>): Array<Outgoing> {
	const replies: Array<Outgoing> = [];
	const sender = from.localIdentity ?? '';
	for (const {message, to: target} of out) {
		for (const session of to) {
			if (target && target !== session.localIdentity) continue;
			replies.push(...session.receive(sender, message));
		}
	}
	return replies;
}

function sample(timeline: Timeline, overrides: Partial<HostSample> = {}): HostSample {
	return {timeline, broadcast: false, videoChanged: false, ended: false, ...overrides};
}

function buffering(now: number, overrides: Partial<BufferSample> = {}): BufferSample {
	return {state: PlayerState.BUFFERING, current: 30, duration: 600, loadedFraction: 0.05, now, ...overrides};
}

describe('WatchPartySession, Full phase', () => {
	let clock: Clock;
	let a: WatchPartySession;
	let b: WatchPartySession;
	let c: WatchPartySession;
	let all: Array<WatchPartySession>;

	function make(local: string, remotes: Array<string>): WatchPartySession {
		const session = new WatchPartySession({now: clock.now, createSid: nextSid});
		session.bind(local, remotes);
		return session;
	}

	function others(session: WatchPartySession): Array<WatchPartySession> {
		return all.filter((other) => other !== session);
	}

	// Sends and keeps delivering replies until everyone is quiet.
	function run(from: WatchPartySession, out: Array<Outgoing>): void {
		let queue: Array<[WatchPartySession, Array<Outgoing>]> = [[from, out]];
		for (let round = 0; round < 10 && queue.length > 0; round++) {
			const next: Array<[WatchPartySession, Array<Outgoing>]> = [];
			for (const [sender, messages] of queue) {
				for (const session of others(sender)) {
					const replies = deliver(sender, messages, [session]);
					if (replies.length > 0) next.push([session, replies]);
				}
			}
			queue = next;
		}
	}

	function startAndJoin(): void {
		run(a, a.start(VIDEO, 30));
		run(b, b.join());
		run(c, c.join());
	}

	beforeEach(() => {
		clock = new Clock();
		a = make(A, [B, C]);
		b = make(B, [A, C]);
		c = make(C, [A, B]);
		all = [a, b, c];
	});

	describe('queue', () => {
		it('takes an add from a member and shows it to everyone', () => {
			startAndJoin();
			const add = b.addToQueue(V1, 90);
			expect(types(add)).toEqual([`queue-add>${A}`]);
			const reply = deliver(b, add, [a]);
			expect(types(reply)).toEqual(['queue']);
			run(a, reply);
			for (const session of all) expect(session.fullView.queue).toEqual([{videoId: V1, by: '2', start: 90}]);
			expect(b.fullView.addResult).toEqual({videoId: V1, start: 90, status: 'added'});
		});

		it('nacks a duplicate to the adder only', () => {
			startAndJoin();
			run(b, b.addToQueue(VIDEO, 0));
			expect(b.fullView.addResult?.status).toBe('duplicate');
			expect(c.fullView.addResult).toBeNull();
		});

		it('lets the host add without the per-sender limits', () => {
			startAndJoin();
			const out = a.addToQueue(V1, 0);
			expect(types(out)).toEqual(['queue']);
			expect(types(a.addToQueue(V2, 0))).toEqual([]);
			expect(a.fullView.queue.map((item) => item.videoId)).toEqual([V1, V2]);
			expect(a.fullView.addResult).toEqual({videoId: V2, status: 'added'});
			clock.advance(500);
			expect(types(a.tick())).toEqual(['queue']);
		});

		it('ignores adds from viewers who never joined and from people not in the room', () => {
			run(a, a.start(VIDEO, 30));
			expect(b.addToQueue(V1, 0)).toEqual([]);
			expect(a.receive(B, {type: 'queue-add', sid: a.view?.sid ?? '', videoId: V1})).toEqual([]);
			expect(a.receive('user_9_z', {type: 'queue-add', sid: a.view?.sid ?? '', videoId: V1})).toEqual([]);
			expect(a.fullView.queue).toEqual([]);
		});

		it('shares per-user limits between two connections of one user, across a reconnect', () => {
			a = make(A, [B, B2]);
			const phone = make(B2, [A, B]);
			b = make(B, [A, B2]);
			all = [a, b, phone];
			run(a, a.start(VIDEO, 30));
			run(b, b.join());
			run(phone, phone.join());
			run(b, b.addToQueue(V1, 0));
			run(phone, phone.addToQueue(V2, 0));
			expect(phone.fullView.addResult?.status).toBe('rate');
			a.participantLeft(B2);
			a.participantJoined(B2);
			run(phone, phone.join());
			run(phone, phone.addToQueue(V2, 0));
			expect(phone.fullView.addResult?.status).toBe('rate');
			clock.advance(QUEUE_ADD_MIN_MS);
			run(phone, phone.addToQueue(V2, 0));
			expect(phone.fullView.addResult?.status).toBe('added');
		});

		it('drops a queue, nack or reply that does not come from the host', () => {
			startAndJoin();
			const sid = a.view?.sid ?? '';
			const gen = a.view?.gen ?? 1;
			b.receive(C, {type: 'queue', sid, gen, qrev: 9, autoplay: true, items: [{videoId: V3, by: '3'}]});
			expect(b.fullView.queue).toEqual([]);
			b.addToQueue(V1, 0);
			b.receive(C, {type: 'queue-nack', sid, videoId: V1, reason: 'full'});
			expect(b.fullView.addResult?.status).toBe('sent');
			b.receive(A, {type: 'queue-nack', sid, videoId: V2, reason: 'full'});
			expect(b.fullView.addResult?.status).toBe('sent');
			run(b, b.requestControl());
			b.receive(C, {type: 'control-reply', sid, gen, reason: 'declined'});
			expect(b.fullView.requesterStatus).toBe('asked');
		});

		it('answers hello with the state and then the queue', () => {
			startAndJoin();
			run(a, a.addToQueue(V1, 0));
			clock.advance(3000);
			const reply = a.receive(B, {type: 'hello', sid: a.view?.sid, caps: ['queue']});
			expect(types(reply)).toEqual([`state>${B}`, `queue>${B}`]);
		});

		it('asks for a fresh copy when the heartbeat qrev differs, rate-limited', () => {
			startAndJoin();
			a.addToQueue(V1, 0);
			clock.advance(HEARTBEAT_MS);
			const heartbeat = a.tick().filter(({message}) => message.type === 'state');
			deliver(a, heartbeat, [b]);
			expect(b.fullView.queue).toEqual([]);
			clock.advance(1000);
			expect(types(b.tick())).toEqual(['hello']);
			clock.advance(1000);
			expect(types(b.tick())).toEqual([]);
			clock.advance(QUEUE_RESYNC_MIN_MS);
			expect(types(b.tick())).toEqual(['hello']);
		});

		it('sends the queue before the handoff, and the new host sends its own after its state', () => {
			startAndJoin();
			run(a, a.addToQueue(V1, 0));
			const out = a.passControl(B);
			expect(types(out)).toEqual(['queue', 'host']);
			const reply = deliver(a, out, [b]);
			expect(types(reply)).toEqual(['state', 'queue']);
			expect(find(reply, 'queue')?.items).toEqual([{videoId: V1, by: '1'}]);
			expect(find(reply, 'state')?.qrev).toBe(1);
		});

		it('keeps the copy through an election and sends it after the first state', () => {
			startAndJoin();
			run(a, a.addToQueue(V1, 0));
			const out = b.participantLeft(A);
			expect(types(out)).toEqual(['state', 'queue']);
			expect(b.fullView.queue.map((item) => item.videoId)).toEqual([V1]);
			c.participantLeft(A);
			deliver(b, out, [c]);
			expect(c.fullView.queue.map((item) => item.videoId)).toEqual([V1]);
		});

		it('replaces a copy with equal qrev from a different gen or host (split election)', () => {
			startAndJoin();
			const sid = a.view?.sid ?? '';
			b.receive(A, {type: 'queue', sid, gen: 1, qrev: 4, autoplay: false, items: [{videoId: V1, by: '1'}]});
			// C won an election B didn't see, from a copy at the same qrev with other items.
			const takeover: StateMessage = {
				type: 'state',
				sid,
				gen: 2,
				host: C,
				videoId: VIDEO,
				playing: false,
				position: 30,
				rate: 1,
				sentAt: 1,
				members: [A, B, C],
				caps: ['queue', 'control', 'hold'],
				qrev: 4,
			};
			b.receive(C, takeover);
			expect(b.view?.host).toBe(C);
			clock.advance(1000);
			expect(types(b.tick())).toEqual(['hello']);
			b.receive(C, {type: 'queue', sid, gen: 2, qrev: 4, autoplay: false, items: [{videoId: V2, by: '3'}]});
			expect(b.fullView.queue.map((item) => item.videoId)).toEqual([V2]);
		});

		it('moves, removes and plays from the queue', () => {
			startAndJoin();
			a.addToQueue(V1, 0);
			a.addToQueue(V2, 15);
			a.addToQueue(V3, 0);
			expect(a.moveInQueue(V3, -1)?.index).toBe(1);
			expect(a.moveInQueue(V1, -1)).toBeNull();
			a.removeFromQueue(V1);
			const played = a.playFromQueue(V2);
			expect(played?.start).toBe(15);
			expect(types(played?.out ?? [])).toEqual(['state', 'queue']);
			const state = find(played?.out ?? [], 'state');
			expect(state).toMatchObject({videoId: V2, playing: false, position: 15, gen: 2});
			expect(a.fullView.queue.map((item) => item.videoId)).toEqual([V3]);
			expect(b.moveInQueue(V3, 1)).toBeNull();
		});

		it('offers a pending add again when the host changes', () => {
			startAndJoin();
			b.addToQueue(V1, 0);
			run(a, a.passControl(C));
			expect(b.fullView.addResult?.status).toBe('host-changed');
		});
	});

	describe('autoplay', () => {
		function hostPlaying(): Timeline {
			startAndJoin();
			a.addToQueue(V1, 20);
			a.setAutoplay(true);
			const timeline = {...(a.timeline as Timeline), playing: true, position: 590, anchor: clock.value};
			a.applyHostSample(sample(timeline, {broadcast: true}));
			return timeline;
		}

		it('advances AUTOPLAY_DELAY_MS after ENDED with a playing state', () => {
			const timeline = hostPlaying();
			clock.advance(10_000);
			a.applyHostSample(
				sample({...timeline, playing: false, position: 600, anchor: clock.value}, {broadcast: true, ended: true}),
			);
			expect(a.takeAdvance(true)).toBeNull();
			clock.advance(AUTOPLAY_DELAY_MS);
			const advance = a.takeAdvance(true);
			expect(advance).toMatchObject({videoId: V1, start: 20});
			expect(find(advance?.out ?? [], 'state')).toMatchObject({videoId: V1, playing: true, position: 20});
			expect(types(advance?.out ?? [])).toEqual(['state', 'queue']);
			expect(a.fullView.queue).toEqual([]);
		});

		it('waits while the player is under half visible', () => {
			const timeline = hostPlaying();
			a.applyHostSample(sample({...timeline, playing: false}, {broadcast: true, ended: true}));
			clock.advance(AUTOPLAY_DELAY_MS * 3);
			expect(a.takeAdvance(false)).toBeNull();
			expect(a.takeAdvance(true)?.videoId).toBe(V1);
		});

		it('is cancelled by a pause, seek or play during the wait, and stays off when toggled off', () => {
			const timeline = hostPlaying();
			a.applyHostSample(sample({...timeline, playing: false}, {broadcast: true, ended: true}));
			a.applyHostSample(sample({...timeline, playing: false, position: 100}, {broadcast: true}));
			clock.advance(AUTOPLAY_DELAY_MS);
			expect(a.takeAdvance(true)).toBeNull();
			expect(a.fullView.canPlayNext).toBe(false);
			a.setAutoplay(false);
			a.applyHostSample(sample({...timeline, playing: false, position: 600}, {broadcast: true, ended: true}));
			clock.advance(AUTOPLAY_DELAY_MS);
			expect(a.takeAdvance(true)).toBeNull();
			expect(a.fullView.canPlayNext).toBe(true);
			expect(a.takeAdvance(true, true)?.videoId).toBe(V1);
		});

		it('ends with no player mounted once the timeline passes a fixed duration', () => {
			const timeline = hostPlaying();
			a.noteDuration(600);
			clock.advance(500);
			a.noteDuration(600);
			a.applyHostSample(sample({...timeline, anchor: clock.value, position: 595}));
			clock.advance(4000);
			expect(find(a.tick(), 'state')).toBeUndefined();
			clock.advance(1500);
			const out = a.tick();
			expect(find(out, 'state')).toMatchObject({playing: false, position: 600});
			clock.advance(AUTOPLAY_DELAY_MS);
			expect(a.takeAdvance(true)?.videoId).toBe(V1);
		});

		it('never ends on duration 0 or a growing live duration', () => {
			hostPlaying();
			for (let i = 0; i < 6; i++) {
				a.noteDuration(i < 3 ? 0 : 1000 + i);
				clock.advance(500);
			}
			clock.advance(60_000);
			a.tick();
			expect(a.timeline?.playing).toBe(true);
		});

		it('goes back to paused and asks for a tap when the host is blocked', () => {
			const timeline = hostPlaying();
			a.applyHostSample(sample({...timeline, playing: false}, {broadcast: true, ended: true}));
			clock.advance(AUTOPLAY_DELAY_MS);
			a.takeAdvance(true);
			const out = a.autoplayBlocked();
			expect(find(out, 'state')).toMatchObject({videoId: V1, playing: false, position: 20});
			expect(a.fullView.needsPlayTap).toBe(true);
			expect(a.autoplayBlocked()).toEqual([]);
		});

		it('keeps everyone playing when the host is blocked outside an advance', () => {
			const timeline = hostPlaying();
			expect(a.autoplayBlocked()).toEqual([]);
			expect(a.hostNeedsPlayTap).toBe(true);
			expect(a.timeline?.playing).toBe(true);
			a.applyHostSample(sample({...timeline, anchor: clock.value}));
			expect(a.hostNeedsPlayTap).toBe(false);
		});
	});

	describe('ask for control', () => {
		it('passes control when the host accepts, and drops the other requests', () => {
			startAndJoin();
			const ask = b.requestControl();
			expect(types(ask)).toEqual([`control-request>${A}`]);
			expect(b.fullView.requesterStatus).toBe('asked');
			deliver(b, ask, [a]);
			deliver(c, c.requestControl(), [a]);
			expect(a.fullView.requests).toEqual([B, C]);
			const out = a.acceptControlRequest(B);
			expect(types(out)).toEqual(['host']);
			run(a, out);
			expect(b.role).toBe('host');
			expect(a.fullView.requests).toEqual([]);
			expect(c.fullView.requesterStatus).toBe('cooldown');
		});

		it('declines with a reply and a cooldown on both sides', () => {
			startAndJoin();
			deliver(b, b.requestControl(), [a]);
			const out = a.declineControlRequest(B);
			expect(types(out)).toEqual([`control-reply>${B}`]);
			deliver(a, out, [b]);
			expect(b.fullView.requesterResult).toBe('declined');
			expect(b.fullView.requesterStatus).toBe('cooldown');
			expect(b.requestControl()).toEqual([]);
			deliver(b, [{message: {type: 'control-request', sid: a.view?.sid ?? '', gen: 1}, to: A}], [a]);
			expect(a.fullView.requests).toEqual([]);
			clock.advance(CONTROL_REQUEST_COOLDOWN_MS);
			expect(types(b.requestControl())).toEqual([`control-request>${A}`]);
		});

		it('expires a request after 30 s with a reply', () => {
			startAndJoin();
			deliver(b, b.requestControl(), [a]);
			clock.advance(CONTROL_REQUEST_TTL_MS);
			const out = a.tick();
			expect(types(out)).toContain(`control-reply>${B}`);
			deliver(a, out, [b]);
			expect(b.fullView.requesterResult).toBe('expired');
		});

		it('keeps requests open through a video change, replying with the new gen', () => {
			startAndJoin();
			deliver(b, b.requestControl(), [a]);
			run(a, a.changeVideo(V1, 0));
			expect(a.fullView.requests).toEqual([B]);
			const out = a.declineControlRequest(B);
			expect(find(out, 'control-reply')?.gen).toBe(2);
			deliver(a, out, [b]);
			expect(b.fullView.requesterResult).toBe('declined');
		});

		it('ignores requests from pending viewers, the absent and stale gens', () => {
			run(a, a.start(VIDEO, 30));
			expect(b.requestControl()).toEqual([]);
			const sid = a.view?.sid ?? '';
			a.receive(B, {type: 'control-request', sid, gen: 1});
			run(b, b.join());
			a.receive(B, {type: 'control-request', sid, gen: 2});
			a.receive('user_9_z', {type: 'control-request', sid, gen: 1});
			expect(a.fullView.requests).toEqual([]);
		});

		it('drops a request when the requester leaves', () => {
			startAndJoin();
			deliver(b, b.requestControl(), [a]);
			expect(a.participantLeft(B).map(({message}) => message.type)).toEqual(['state']);
			expect(a.fullView.requests).toEqual([]);
			const sid = a.view?.sid ?? '';
			a.participantJoined(B2);
			a.receive(B2, {type: 'ack', sid, gen: 1});
			a.receive(B2, {type: 'control-request', sid, gen: 1});
			expect(a.fullView.requests).toEqual([]);
			clock.advance(CONTROL_REQUEST_COOLDOWN_MS);
			a.receive(B2, {type: 'control-request', sid, gen: 1});
			expect(a.fullView.requests).toEqual([B2]);
		});
	});

	describe('buffering hold', () => {
		function playing(): void {
			startAndJoin();
			const timeline = {...(a.timeline as Timeline), playing: true, anchor: clock.value};
			run(a, a.applyHostSample(sample(timeline, {broadcast: true})));
		}

		function stallB(): Array<Outgoing> {
			b.observePlayer(buffering(clock.value));
			clock.advance(BUFFER_REPORT_DELAY_MS);
			return b.observePlayer(buffering(clock.value));
		}

		it('holds everyone while a member buffers, then resumes together from P', () => {
			playing();
			const report = stallB();
			expect(types(report)).toEqual(['buffering']);
			deliver(b, report, [a, c]);
			expect(c.fullView.waitingFor).toEqual([B]);
			const start = a.tick({hostPlayerTime: 31});
			const state = find(start, 'state');
			expect(state).toMatchObject({playing: false, position: 31, hold: true});
			run(a, start);
			expect(b.holding).toBe(true);
			expect(c.holdPosition).toBe(31);
			expect(a.fullView.waitingFor).toEqual([B]);
			clock.advance(HEARTBEAT_MS);
			expect(find(a.tick(), 'state')?.hold).toBe(true);
			const hello = a.receive(C, {type: 'hello', sid: a.view?.sid});
			expect(find(hello, 'state')?.hold).toBe(true);
			const ready = b.observePlayer(buffering(clock.value, {state: PlayerState.PAUSED, loadedFraction: 1}));
			expect(find(ready, 'buffering')?.waiting).toBe(false);
			run(b, ready);
			const resume = a.tick();
			expect(find(resume, 'state')).toMatchObject({playing: true, position: 31});
			expect(find(resume, 'state')?.hold).toBeUndefined();
			run(a, resume);
			expect(c.holding).toBe(false);
			expect(c.fullView.waitingFor).toEqual([]);
		});

		it('waits HOLD_MIN_MS before resuming', () => {
			playing();
			run(b, stallB());
			run(a, a.tick());
			run(b, b.observePlayer(buffering(clock.value, {state: PlayerState.PAUSED, loadedFraction: 1})));
			clock.advance(HOLD_MIN_MS - 1);
			expect(find(a.tick(), 'state')).toBeUndefined();
			clock.advance(1);
			expect(find(a.tick(), 'state')?.playing).toBe(true);
		});

		it('continues without the waiter after HOLD_MAX_MS and leaves them out', () => {
			playing();
			run(b, stallB());
			run(a, a.tick());
			clock.advance(HOLD_MAX_MS);
			const out = a.tick();
			expect(find(out, 'state')).toMatchObject({playing: true});
			run(a, out);
			clock.advance(6000);
			expect(a.receive(B, {type: 'buffering', sid: a.view?.sid ?? '', gen: 1, waiting: true})).toEqual([]);
			expect(a.tick().some(({message}) => message.type === 'state' && message.hold)).toBe(false);
			clock.advance(HOLD_MIN_MS);
			expect(b.fullView.excludedFromHold).toBe(true);
		});

		it('ends the hold with "Continue without them", like the timeout', () => {
			playing();
			run(b, stallB());
			run(a, a.tick({hostPlayerTime: 31}));
			expect(find(a.continueWithoutWaiting(), 'state')).toMatchObject({playing: true, position: 31});
			expect(a.holding).toBe(false);
			clock.advance(6000);
			run(b, b.observePlayer(buffering(clock.value, {state: PlayerState.PLAYING, loadedFraction: 1})));
			run(b, stallB());
			expect(find(a.tick(), 'state')?.hold).toBeUndefined();
		});

		it('ends the hold when the host presses play', () => {
			playing();
			run(b, stallB());
			run(a, a.tick({hostPlayerTime: 31}));
			const play = a.applyHostSample(
				sample({...(a.timeline as Timeline), playing: true, anchor: clock.value}, {broadcast: true}),
			);
			expect(find(play, 'state')).toMatchObject({playing: true});
			expect(find(play, 'state')?.hold).toBeUndefined();
			expect(a.holding).toBe(false);
		});

		it('ends the hold without resuming when the host seeks', () => {
			playing();
			run(b, stallB());
			run(a, a.tick({hostPlayerTime: 31}));
			const paused = a.applyHostSample(sample({...(a.timeline as Timeline), anchor: clock.value}));
			expect(paused).toEqual([]);
			expect(a.holding).toBe(true);
			const seek = a.applyHostSample(
				sample({...(a.timeline as Timeline), position: 80, anchor: clock.value}, {broadcast: true}),
			);
			expect(find(seek, 'state')).toMatchObject({playing: false, position: 80});
			expect(find(seek, 'state')?.hold).toBeUndefined();
		});

		it('reports a stall again after the host cancels the hold and plays', () => {
			playing();
			run(b, stallB());
			run(a, a.tick({hostPlayerTime: 31}));
			run(
				a,
				a.applyHostSample(sample({...(a.timeline as Timeline), position: 80, anchor: clock.value}, {broadcast: true})),
			);
			expect(b.holding).toBe(false);
			expect(b.observePlayer(buffering(clock.value))).toEqual([]);
			run(
				a,
				a.applyHostSample(sample({...(a.timeline as Timeline), playing: true, anchor: clock.value}, {broadcast: true})),
			);
			const report = stallB();
			expect(find(report, 'buffering')?.waiting).toBe(true);
			run(b, report);
			expect(a.fullView.waitingFor).toEqual([B]);
		});

		it('reports the host its own stall again after it cancels the hold', () => {
			playing();
			a.observePlayer(buffering(clock.value));
			clock.advance(BUFFER_REPORT_DELAY_MS);
			a.observePlayer(buffering(clock.value));
			run(a, a.tick({hostPlayerTime: 33}));
			run(
				a,
				a.applyHostSample(sample({...(a.timeline as Timeline), position: 80, anchor: clock.value}, {broadcast: true})),
			);
			run(
				a,
				a.applyHostSample(sample({...(a.timeline as Timeline), playing: true, anchor: clock.value}, {broadcast: true})),
			);
			a.observePlayer(buffering(clock.value));
			clock.advance(BUFFER_REPORT_DELAY_MS);
			expect(find(a.observePlayer(buffering(clock.value)), 'buffering')?.waiting).toBe(true);
			expect(a.fullView.waitingFor).toEqual([A]);
		});

		it('clears the hold on a handoff and on an election', () => {
			playing();
			run(b, stallB());
			run(a, a.tick());
			run(a, a.passControl(C));
			expect(c.role).toBe('host');
			expect(c.holding).toBe(false);
			expect(b.holding).toBe(false);
		});

		it('clears the hold when the host leaves and someone is elected', () => {
			playing();
			run(b, stallB());
			run(a, a.tick());
			expect(c.holding).toBe(true);
			const out = b.participantLeft(A);
			c.participantLeft(A);
			expect(b.role).toBe('host');
			expect(b.holding).toBe(false);
			expect(find(out, 'state')?.hold).toBeUndefined();
			expect(c.holding).toBe(false);
		});

		it('stops reporting when the follower detaches, and does not report for an MVP host', () => {
			playing();
			run(b, stallB());
			b.detach();
			const out = b.observePlayer(buffering(clock.value));
			expect(find(out, 'buffering')?.waiting).toBe(false);
			expect(b.observePlayer(null)).toEqual([]);
		});

		it('clears waiting on a video change', () => {
			playing();
			run(b, stallB());
			run(a, a.changeVideo(V1, 0));
			expect(a.fullView.waitingFor).toEqual([]);
			expect(c.fullView.waitingFor).toEqual([]);
		});

		it('feeds the host its own stall', () => {
			playing();
			a.observePlayer(buffering(clock.value));
			clock.advance(BUFFER_REPORT_DELAY_MS);
			const out = a.observePlayer(buffering(clock.value));
			expect(types(out)).toEqual(['buffering']);
			expect(find(a.tick({hostPlayerTime: 33}), 'state')).toMatchObject({hold: true, position: 33});
		});

		it('does not hold with "Wait for everyone" off', () => {
			playing();
			a.setWaitForEveryone(false);
			run(b, stallB());
			expect(find(a.tick(), 'state')).toBeUndefined();
			expect(a.holding).toBe(false);
		});
	});

	describe('mixed versions', () => {
		function mvpState(overrides: Partial<StateMessage> = {}): StateMessage {
			return {
				type: 'state',
				sid: 'MMMMMMMMMMMMMMMM',
				gen: 1,
				host: A,
				videoId: VIDEO,
				playing: true,
				position: 10,
				rate: 1,
				sentAt: 1,
				members: [A, B],
				...overrides,
			};
		}

		it('hides the Full features and sends nothing new under an MVP host', () => {
			b.receive(A, mvpState());
			b.join();
			expect(b.fullView.hostCaps).toEqual([]);
			expect(b.addToQueue(V1, 0)).toEqual([]);
			expect(b.requestControl()).toEqual([]);
			b.observePlayer(buffering(clock.value));
			clock.advance(BUFFER_REPORT_DELAY_MS);
			expect(b.observePlayer(buffering(clock.value))).toEqual([]);
			clock.advance(10_000);
			expect(b.tick()).toEqual([]);
		});

		it('clears the queue copy when an MVP client takes over', () => {
			startAndJoin();
			run(a, a.addToQueue(V1, 0));
			expect(b.fullView.queue).toHaveLength(1);
			const sid = a.view?.sid ?? '';
			const handoff = a.passControl(C);
			deliver(a, handoff, [b]);
			b.receive(C, {...mvpState(), sid, gen: 2, host: C, members: [A, B, C]});
			expect(b.fullView.queue).toEqual([]);
			expect(b.fullView.hostCaps).toEqual([]);
		});

		it('sends nothing new between a handoff to an MVP client and its first state', () => {
			startAndJoin();
			const sid = a.view?.sid ?? '';
			deliver(a, a.passControl(C), [b]);
			expect(b.fullView.hostCaps).toEqual([]);
			expect(b.addToQueue(V1, 0)).toEqual([]);
			expect(b.requestControl()).toEqual([]);
			b.receive(C, {...mvpState(), sid, gen: 2, host: C, members: [A, B, C]});
			expect(b.fullView.hostCaps).toEqual([]);
			expect(b.requestControl()).toEqual([]);
		});

		it('ends a pending add and request when the host state stops carrying caps', () => {
			startAndJoin();
			b.addToQueue(V1, 0);
			b.requestControl();
			const sid = a.view?.sid ?? '';
			b.receive(A, {...mvpState(), sid, gen: 1, host: A, members: [A, B, C]});
			expect(b.fullView.addResult?.status).toBe('host-changed');
			expect(b.fullView.requesterStatus).toBe('cooldown');
			expect(b.fullView.requesterResult).toBeNull();
		});

		it('marks members whose hello or ack carried no caps', () => {
			startAndJoin();
			a.receive(B, {type: 'ack', sid: a.view?.sid ?? '', gen: 1});
			expect(a.fullView.olderMembers).toEqual([B]);
		});
	});
});
