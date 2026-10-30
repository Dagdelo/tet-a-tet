// SPDX-License-Identifier: AGPL-3.0-or-later

import {MAX_GEN, type StateMessage} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {
	ENDED_SID_TTL_MS,
	HELLO_REPLY_MIN_MS,
	HOST_SILENCE_MS,
	MAX_ENDED_SIDS,
	type Outgoing,
	WatchPartySession,
} from '@app/features/tetatet/watch_party/WatchPartySession';
import {HEARTBEAT_MS} from '@app/features/tetatet/watch_party/WatchPartySync';
import {beforeEach, describe, expect, it} from 'vitest';

const A = 'user_1_a';
const B = 'user_2_b';
const C = 'user_3_c';
const VIDEO = 'dQw4w9WgXcQ';
const OTHER = 'aaaaaaaaaaa';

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
	return `S${String(sidCounter).padStart(15, '0')}`;
}

function makeSession(clock: Clock, local: string, remotes: Array<string>): WatchPartySession {
	const session = new WatchPartySession({now: clock.now, createSid: nextSid});
	session.bind(local, remotes);
	return session;
}

function only(out: Array<Outgoing>): Outgoing {
	expect(out).toHaveLength(1);
	return out[0];
}

function stateOf(out: Array<Outgoing>): StateMessage {
	const {message} = only(out);
	expect(message.type).toBe('state');
	return message as StateMessage;
}

// Delivers every message from `from` to each listed session, like a reliable broadcast.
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

describe('WatchPartySession', () => {
	let clock: Clock;
	let a: WatchPartySession;
	let b: WatchPartySession;
	let c: WatchPartySession;

	beforeEach(() => {
		clock = new Clock();
		a = makeSession(clock, A, [B, C]);
		b = makeSession(clock, B, [A, C]);
		c = makeSession(clock, C, [A, B]);
	});

	function startAtA(): StateMessage {
		const state = stateOf(a.start(VIDEO, 30));
		deliver(a, [{message: state}], [b, c]);
		return state;
	}

	function joinAll(): void {
		for (const follower of [b, c]) {
			const replies = deliver(
				follower,
				follower.join(),
				[a, b, c].filter((s) => s !== follower),
			);
			deliver(a, replies, [b, c]);
		}
	}

	it('starts a session paused at the start time', () => {
		const state = startAtA();
		expect(state).toMatchObject({gen: 1, host: A, videoId: VIDEO, playing: false, position: 30, members: [A]});
		expect(a.role).toBe('host');
		expect(b.role).toBe('follower');
		expect(b.followerStatus).toBe('pending');
		expect(b.view?.host).toBe(A);
	});

	it('does not start a second session over an existing one', () => {
		startAtA();
		expect(b.start(OTHER, 0)).toEqual([]);
	});

	it('answers hello with a directed state, at most every 2 s per sender', () => {
		startAtA();
		const late = makeSession(clock, 'user_4_d', [A, B, C]);
		a.participantJoined('user_4_d');
		const reply = a.receive('user_4_d', {type: 'hello'});
		expect(only(reply).to).toBe('user_4_d');
		deliver(a, reply, [late]);
		expect(late.view?.sid).toBe(a.view?.sid);
		expect(a.receive('user_4_d', {type: 'hello'})).toEqual([]);
		clock.advance(HELLO_REPLY_MIN_MS);
		expect(a.receive('user_4_d', {type: 'hello'})).toHaveLength(1);
		expect(b.receive('user_4_d', {type: 'hello'})).toEqual([]);
	});

	it('adds a member on ack and broadcasts right away', () => {
		startAtA();
		const ack = b.join();
		expect(only(ack).message).toMatchObject({type: 'ack'});
		expect(b.followerStatus).toBe('synced');
		const replies = deliver(b, ack, [a, c]);
		expect(stateOf(replies).members).toEqual([A, B]);
		expect(c.view?.members).toEqual([A, B]);
	});

	it('ignores acks from people not in the room', () => {
		startAtA();
		expect(a.receive('user_9_z', {type: 'ack', sid: a.view?.sid ?? '', gen: 1})).toEqual([]);
		expect(a.view?.members).toEqual([A]);
	});

	it('re-sends an ack when the host state still lacks us', () => {
		const state = startAtA();
		b.join();
		clock.advance(HEARTBEAT_MS);
		const replies = b.receive(A, {...state, sentAt: state.sentAt + 1});
		expect(only(replies).message).toMatchObject({type: 'ack'});
	});

	it('follows state updates on the same claim', () => {
		const state = startAtA();
		b.receive(A, {...state, playing: true, position: 42});
		expect(b.timeline).toMatchObject({playing: true, position: 42, anchor: clock.value});
	});

	it('sends heartbeats', () => {
		startAtA();
		expect(a.tick()).toEqual([]);
		clock.advance(HEARTBEAT_MS);
		expect(stateOf(a.tick()).gen).toBe(1);
	});

	it('extrapolates the position in a heartbeat with no player', () => {
		startAtA();
		a.applyHostSample({
			timeline: {videoId: VIDEO, playing: true, position: 30, rate: 2, anchor: clock.value},
			broadcast: false,
			videoChanged: false,
			ended: false,
		});
		clock.advance(HEARTBEAT_MS);
		expect(stateOf(a.tick()).position).toBe(40);
	});

	it('bumps gen on a video change', () => {
		startAtA();
		const state = stateOf(a.changeVideo(OTHER, 5));
		expect(state).toMatchObject({gen: 2, videoId: OTHER, playing: false, position: 5});
		deliver(a, [{message: state}], [b]);
		expect(b.view?.gen).toBe(2);
		expect(b.timeline?.videoId).toBe(OTHER);
	});

	it('passes control to a present member', () => {
		startAtA();
		joinAll();
		expect(a.passControl('user_9_z')).toEqual([]);
		const out = a.passControl(B);
		const message = only(out).message;
		expect(message).toMatchObject({type: 'host', host: B, gen: 2});
		expect(a.role).toBe('follower');
		expect(a.followerStatus).toBe('synced');
		const replies = deliver(a, out, [b, c]);
		expect(b.role).toBe('host');
		expect(c.view?.host).toBe(B);
		expect(stateOf(replies)).toMatchObject({host: B, gen: 2});
	});

	it('rejects a handoff from someone who is not host, or with the wrong gen', () => {
		const state = startAtA();
		joinAll();
		const fields = {...state, members: [A, B, C]};
		expect(c.receive(B, {...fields, type: 'host', host: B, gen: 2})).toEqual([]);
		expect(c.view?.host).toBe(A);
		expect(c.receive(A, {...fields, type: 'host', host: B, gen: 3})).toEqual([]);
		expect(c.view?.host).toBe(A);
	});

	it('elects the lowest member when the host leaves, resuming paused', () => {
		const state = startAtA();
		joinAll();
		deliver(a, [{message: {...state, playing: true, members: [A, B, C]}}], [b, c]);
		clock.advance(2000);
		const fromB = b.participantLeft(A);
		const fromC = c.participantLeft(A);
		expect(fromC).toEqual([]);
		const elected = stateOf(fromB);
		expect(elected).toMatchObject({host: B, gen: 2, playing: false, members: [B, C]});
		expect(elected.position).toBeCloseTo(32);
		deliver(b, fromB, [c]);
		expect(c.view?.host).toBe(B);
	});

	it('counts an ack seen just before the host leaves', () => {
		startAtA();
		const ack = c.join();
		deliver(c, ack, [b]);
		expect(b.view?.members).toEqual([A, C]);
		expect(stateOf(c.participantLeft(A)).host).toBe(C);
		expect(b.participantLeft(A)).toEqual([]);
	});

	it('never elects a pending viewer, and goes idle with nobody left', () => {
		startAtA();
		expect(b.participantLeft(A)).toEqual([]);
		expect(b.role).toBe('idle');
	});

	it('elects on orphan', () => {
		startAtA();
		joinAll();
		const out = a.stepDown();
		expect(only(out).message).toMatchObject({type: 'orphan'});
		expect(a.role).toBe('idle');
		const replies = deliver(a, out, [b, c]);
		expect(stateOf(replies).host).toBe(B);
	});

	it('elects after host silence only when the host is gone from the room', () => {
		startAtA();
		joinAll();
		clock.advance(HOST_SILENCE_MS + 1);
		expect(b.tick()).toEqual([]);
		b.bind(B, [C], true);
		expect(stateOf(b.tick()).host).toBe(B);
	});

	it('keeps ended sids dead past 60 s until unbind', () => {
		const state = startAtA();
		joinAll();
		const out = a.end();
		deliver(a, out, [b, c]);
		expect(b.role).toBe('idle');
		clock.advance(ENDED_SID_TTL_MS * 5);
		expect(b.receive(C, {...state, host: C, gen: 2})).toEqual([]);
		expect(b.role).toBe('idle');
		b.unbind();
		b.bind(B, [A, C]);
		b.receive(C, {...state, host: C, gen: 2});
		expect(b.role).toBe('follower');
	});

	it('keeps a fresh ended sid across an unbind', () => {
		const state = startAtA();
		deliver(a, a.end(), [b]);
		b.unbind();
		b.bind(B, [A, C]);
		expect(b.receive(A, state)).toEqual([]);
		expect(b.role).toBe('idle');
	});

	it('needs a new tap for a replayed session after its tombstone is evicted', () => {
		const state = startAtA();
		b.join();
		deliver(a, a.end(), [b]);
		for (let i = 0; i < MAX_ENDED_SIDS; i++) {
			const next = stateOf(a.start(VIDEO, 0));
			b.receive(A, next);
			b.receive(A, {type: 'end', sid: next.sid, gen: 1});
			a.end();
		}
		expect(b.isEnded(state.sid)).toBe(false);
		b.receive(A, {...state, sentAt: state.sentAt + 1});
		expect(b.role).toBe('follower');
		expect(b.followerStatus).toBe('pending');
	});

	it('ignores end from a non-host', () => {
		const state = startAtA();
		expect(b.receive(C, {type: 'end', sid: state.sid, gen: 1})).toEqual([]);
		expect(b.role).toBe('follower');
	});

	it('rejects a state whose host is not the sender', () => {
		const state = startAtA();
		expect(b.receive(C, {...state, host: A, position: 99})).toEqual([]);
		expect(b.timeline?.position).toBe(30);
	});

	it('settles two simultaneous starts on the lower host, from both sides', () => {
		const fromA = stateOf(a.start(VIDEO, 0));
		const fromB = stateOf(b.start(OTHER, 0));
		expect(a.receive(B, fromB)).toHaveLength(1);
		expect(a.role).toBe('host');
		b.receive(A, fromA);
		expect(b.role).toBe('follower');
		expect(b.followerStatus).toBe('pending');
		expect(b.view?.host).toBe(A);
	});

	it('settles a split election on the lower host, and the loser stays joined', () => {
		startAtA();
		joinAll();
		// C loses sight of B as a member, so both elect themselves when A leaves.
		c.participantLeft(B);
		c.participantJoined(B);
		const fromB = b.participantLeft(A);
		const fromC = c.participantLeft(A);
		expect(stateOf(fromB).host).toBe(B);
		expect(stateOf(fromC).host).toBe(C);
		const resend = deliver(c, fromC, [b]);
		expect(b.role).toBe('host');
		expect(stateOf(resend).host).toBe(B);
		deliver(b, fromB, [c]);
		expect(c.role).toBe('follower');
		expect(c.followerStatus).toBe('synced');
		expect(c.view?.host).toBe(B);
	});

	it('drops a stale gen and the host re-sends its own state', () => {
		const state = startAtA();
		a.changeVideo(OTHER, 0);
		const resend = a.receive(B, {...state, host: B, gen: 1});
		expect(stateOf(resend).gen).toBe(2);
		expect(a.receive(B, {...state, host: B, gen: 1})).toEqual([]);
	});

	it('drops a higher gen claim from someone who never joined', () => {
		const state = startAtA();
		b.join();
		expect(b.receive(C, {...state, host: C, gen: 2})).toEqual([]);
		expect(b.receive(C, {...state, host: C, gen: 3})).toEqual([]);
		expect(b.view?.host).toBe(A);
		expect(b.followerStatus).toBe('synced');
		expect(a.receive(C, {...state, host: C, gen: 2})).toHaveLength(1);
		expect(a.role).toBe('host');
	});

	it('drops a claim on another sid unless both sessions are just starting', () => {
		const state = startAtA();
		joinAll();
		a.changeVideo(OTHER, 0);
		deliver(a, a.changeVideo(VIDEO, 0), [b, c]);
		expect(b.view?.gen).toBe(3);
		const hijack = {...state, sid: 'ZZZZZZZZZZZZZZZZ', host: C, gen: 4, members: [C]};
		expect(b.receive(C, hijack)).toEqual([]);
		expect(b.receive(C, {...hijack, gen: 5})).toEqual([]);
		expect(b.view?.host).toBe(A);
		expect(b.view?.sid).toBe(state.sid);
	});

	it('drops claims more than two gens ahead, so a jump to MAX_GEN does nothing', () => {
		const state = startAtA();
		deliver(a, [{message: {...state, members: [A, C]}}], [b]);
		expect(b.receive(C, {...state, host: C, gen: MAX_GEN})).toEqual([]);
		expect(b.view?.host).toBe(A);
		expect(b.receive(C, {...state, host: C, gen: 4})).toEqual([]);
		expect(b.view?.host).toBe(A);
		b.receive(C, {...state, host: C, gen: 3});
		expect(b.view?.host).toBe(C);
	});

	it('accepts any valid gen when idle', () => {
		const idle = makeSession(clock, B, [C]);
		idle.receive(C, {
			type: 'state',
			sid: 'ZZZZZZZZZZZZZZZZ',
			gen: 500,
			host: C,
			videoId: VIDEO,
			playing: true,
			position: 1,
			rate: 1,
			sentAt: 1,
			members: [C],
		});
		expect(idle.view?.gen).toBe(500);
	});

	it('rolls over to a new sid at MAX_GEN, and followers accept it', () => {
		const huge: StateMessage = {
			type: 'state',
			sid: 'ZZZZZZZZZZZZZZZZ',
			gen: MAX_GEN,
			host: C,
			videoId: VIDEO,
			playing: false,
			position: 0,
			rate: 1,
			sentAt: 1,
			members: [A, C],
		};
		a.receive(C, huge);
		a.join();
		b.receive(C, huge);
		const rolled = stateOf(a.participantLeft(C));
		expect(rolled.gen).toBe(1);
		expect(rolled.host).toBe(A);
		expect(rolled.sid).not.toBe(huge.sid);
		expect(b.participantLeft(C)).toEqual([]);
		b.receive(A, rolled);
		expect(b.view?.sid).toBe(rolled.sid);
		expect(b.view?.host).toBe(A);
	});

	it('follows a new session started by the same host', () => {
		const state = startAtA();
		deliver(a, a.end(), []);
		const next = stateOf(a.start(OTHER, 0));
		expect(next.sid).not.toBe(state.sid);
		b.receive(A, next);
		expect(b.view?.sid).toBe(next.sid);
	});

	it('drops the session on a room change and keeps it on a same-channel hot-swap', () => {
		startAtA();
		joinAll();
		b.bind('user_2_b2', [A, C], true);
		expect(b.view?.members).toContain('user_2_b2');
		expect(b.view?.members).not.toContain(B);
		expect(b.followerStatus).toBe('synced');
		a.bind('user_1_a2', [B, C], true);
		expect(a.view?.host).toBe('user_1_a2');
		expect(stateOf(a.announce()).host).toBe('user_1_a2');
		b.unbind();
		expect(b.role).toBe('idle');
		b.bind(B, [A, C]);
		expect(b.view).toBeNull();
	});

	it('announces with hello as follower or idle', () => {
		expect(only(b.announce()).message).toEqual({type: 'hello', caps: ['queue', 'control', 'hold']});
		const state = startAtA();
		expect(only(b.announce()).message).toEqual({type: 'hello', sid: state.sid, caps: ['queue', 'control', 'hold']});
	});

	it('moves between synced, detached and pending', () => {
		startAtA();
		b.join();
		b.detach();
		expect(b.followerStatus).toBe('detached');
		b.syncNow();
		expect(b.followerStatus).toBe('synced');
		b.markPending();
		expect(b.followerStatus).toBe('pending');
	});

	it('ignores its own messages and non-user senders', () => {
		const state = startAtA();
		expect(a.receive(A, {...state, gen: 2})).toEqual([]);
		expect(b.receive('bot_1_x', {...state, host: 'bot_1_x'})).toEqual([]);
	});
});
