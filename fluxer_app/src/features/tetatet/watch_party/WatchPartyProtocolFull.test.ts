// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	decodeMessage,
	encodeForSend,
	encodeMessage,
	FULL_CAPS,
	MAX_GEN,
	MAX_MEMBERS,
	MAX_PAYLOAD_BYTES,
	MAX_POSITION_SECONDS,
	MAX_QUEUE_ITEMS,
	type QueueMessage,
	type StateMessage,
	userIdOf,
	type WatchPartyMessage,
} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {decodeMessage as decodeMvp} from '@app/features/tetatet/watch_party/WatchPartyProtocolMvp.fixture';
import {describe, expect, it} from 'vitest';

const SID = 'AAAAAAAAAAAAAAAA';
const STATE: StateMessage = {
	type: 'state',
	sid: SID,
	gen: 3,
	host: 'user_1_a',
	videoId: 'dQw4w9WgXcQ',
	playing: true,
	position: 61.2,
	rate: 1,
	sentAt: 1798500000000,
	members: ['user_1_a', 'user_2_b'],
};
const QUEUE: QueueMessage = {
	type: 'queue',
	sid: SID,
	gen: 3,
	qrev: 7,
	autoplay: true,
	items: [
		{videoId: 'dQw4w9WgXcQ', by: '123456789012345678', start: 90},
		{videoId: 'aaaaaaaaaaa', by: '1'},
	],
};

function bytes(value: unknown): Uint8Array {
	return new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
}

function decodeWith(base: object, overrides: Record<string, unknown>) {
	return decodeMessage(bytes({v: 1, ...base, ...overrides}));
}

// Longest connection id the current word lists make: two words and a hyphen, 27 characters.
const REAL_CONNECTION = `${'a'.repeat(13)}-${'b'.repeat(13)}`;

function worstState(connection: string): StateMessage {
	const members = Array.from({length: MAX_MEMBERS}, (_, i) => `user_${10n ** 19n + BigInt(i)}_${connection}`);
	return {
		type: 'state',
		sid: SID,
		gen: MAX_GEN,
		host: members[0],
		videoId: 'AAAAAAAAAAA',
		playing: false,
		position: 99999999.12345679,
		rate: 0.25,
		sentAt: 99999999999999,
		members,
		caps: [...FULL_CAPS],
		qrev: MAX_GEN,
	};
}

describe('Full messages', () => {
	it('round-trips every new message and field', () => {
		const messages: Array<WatchPartyMessage> = [
			{...STATE, caps: ['queue', 'control', 'hold'], hold: true, qrev: 0},
			{...STATE, caps: [], qrev: MAX_GEN},
			{type: 'hello', caps: ['queue']},
			{type: 'hello', sid: SID, caps: ['queue', 'control', 'hold']},
			{type: 'ack', sid: SID, gen: 3, caps: ['hold']},
			QUEUE,
			{...QUEUE, items: [], autoplay: false, qrev: 0},
			{type: 'queue-add', sid: SID, videoId: 'dQw4w9WgXcQ'},
			{type: 'queue-add', sid: SID, videoId: 'dQw4w9WgXcQ', start: 90},
			{type: 'queue-nack', sid: SID, videoId: 'dQw4w9WgXcQ', reason: 'full'},
			{type: 'queue-nack', sid: SID, videoId: 'dQw4w9WgXcQ', reason: 'duplicate'},
			{type: 'queue-nack', sid: SID, videoId: 'dQw4w9WgXcQ', reason: 'limit'},
			{type: 'queue-nack', sid: SID, videoId: 'dQw4w9WgXcQ', reason: 'rate'},
			{type: 'control-request', sid: SID, gen: 3},
			{type: 'control-reply', sid: SID, gen: 3, reason: 'declined'},
			{type: 'control-reply', sid: SID, gen: 3, reason: 'expired'},
			{type: 'control-reply', sid: SID, gen: 3, reason: 'busy'},
			{type: 'buffering', sid: SID, gen: 3, waiting: true},
			{type: 'buffering', sid: SID, gen: 3, waiting: false},
		];
		for (const message of messages) {
			expect(decodeMessage(encodeMessage(message)), JSON.stringify(message)).toEqual({ok: true, message});
		}
	});

	it('leaves hold out of the result unless it is true', () => {
		expect(decodeWith(STATE, {hold: false})).toEqual({ok: true, message: STATE});
		expect(decodeWith(STATE, {hold: 'yes'})).toMatchObject({ok: false, reason: 'field'});
		expect(decodeWith(STATE, {hold: 1})).toMatchObject({ok: false, reason: 'field'});
	});

	it('drops unknown caps strings but keeps the message', () => {
		expect(decodeWith(STATE, {caps: ['queue', 'future-thing', 'hold']})).toEqual({
			ok: true,
			message: {...STATE, caps: ['queue', 'hold']},
		});
	});

	it('rejects bad caps', () => {
		const bad: Array<unknown> = [
			'queue',
			['queue', 'queue'],
			['Queue'],
			['a'.repeat(17)],
			[''],
			[1],
			Array.from({length: 9}, (_, i) => `cap-${'abcdefghi'[i]}`),
		];
		for (const caps of bad) {
			expect(decodeWith(STATE, {caps}), JSON.stringify(caps)).toMatchObject({ok: false, reason: 'field'});
			expect(decodeWith({type: 'hello'}, {caps}), JSON.stringify(caps)).toMatchObject({ok: false, reason: 'field'});
			expect(decodeWith({type: 'ack', sid: SID, gen: 1}, {caps})).toMatchObject({ok: false, reason: 'field'});
		}
	});

	it('does not read caps on a host message', () => {
		const handoff = {...STATE, type: 'host', host: 'user_2_b', gen: 4};
		const result = decodeWith(handoff, {caps: ['queue'], qrev: 3, hold: true});
		expect(result).toEqual({ok: true, message: handoff});
	});

	it('rejects bad qrev', () => {
		for (const qrev of [-1, 1.5, MAX_GEN + 1, '1']) {
			expect(decodeWith(STATE, {qrev})).toMatchObject({ok: false, reason: 'field'});
			expect(decodeWith(QUEUE, {qrev})).toMatchObject({ok: false, reason: 'field'});
		}
	});

	it('rejects bad queues', () => {
		const item = (i: number) => ({videoId: `A${String(i).padStart(10, '0')}`, by: '1'});
		const bad: Array<Record<string, unknown>> = [
			{items: Array.from({length: MAX_QUEUE_ITEMS + 1}, (_, i) => item(i))},
			{items: [item(1), item(1)]},
			{items: [{videoId: 'short', by: '1'}]},
			{items: [{videoId: 'dQw4w9WgXcQ', by: 'abc'}]},
			{items: [{videoId: 'dQw4w9WgXcQ', by: '1'.repeat(21)}]},
			{items: [{videoId: 'dQw4w9WgXcQ', by: 1}]},
			{items: [{videoId: 'dQw4w9WgXcQ', by: '1', start: 1.5}]},
			{items: [{videoId: 'dQw4w9WgXcQ', by: '1', start: -1}]},
			{items: [{videoId: 'dQw4w9WgXcQ', by: '1', start: MAX_POSITION_SECONDS + 1}]},
			{items: ['dQw4w9WgXcQ']},
			{items: 'x'},
			{autoplay: 'true'},
			{gen: 0},
		];
		for (const overrides of bad) {
			expect(decodeWith(QUEUE, overrides), JSON.stringify(overrides).slice(0, 80)).toMatchObject({
				ok: false,
				reason: 'field',
			});
		}
		expect(decodeWith(QUEUE, {items: Array.from({length: MAX_QUEUE_ITEMS}, (_, i) => item(i))})).toMatchObject({
			ok: true,
		});
	});

	it('rejects bad adds, nacks, requests, replies and buffering reports', () => {
		const add = {type: 'queue-add', sid: SID, videoId: 'dQw4w9WgXcQ'};
		expect(decodeWith(add, {start: 1.5})).toMatchObject({ok: false});
		expect(decodeWith(add, {start: -1})).toMatchObject({ok: false});
		expect(decodeWith(add, {videoId: 'nope'})).toMatchObject({ok: false});
		const nack = {type: 'queue-nack', sid: SID, videoId: 'dQw4w9WgXcQ'};
		expect(decodeWith(nack, {reason: 'nope'})).toMatchObject({ok: false});
		expect(decodeWith(nack, {})).toMatchObject({ok: false});
		expect(decodeWith({type: 'control-request', sid: SID}, {})).toMatchObject({ok: false});
		const reply = {type: 'control-reply', sid: SID, gen: 1};
		expect(decodeWith(reply, {reason: 'accepted'})).toMatchObject({ok: false});
		expect(decodeWith({type: 'buffering', sid: SID, gen: 1}, {waiting: 'true'})).toMatchObject({ok: false});
		expect(decodeWith({type: 'buffering', sid: SID, gen: 1}, {})).toMatchObject({ok: false});
	});
});

describe('payload size', () => {
	it('fits the worst-case queue', () => {
		const items = Array.from({length: MAX_QUEUE_ITEMS}, (_, i) => ({
			videoId: `A${String(i).padStart(10, '0')}`,
			by: String(10n ** 19n + BigInt(i)),
			start: MAX_POSITION_SECONDS,
		}));
		const queue: QueueMessage = {...QUEUE, gen: MAX_GEN, qrev: MAX_GEN, autoplay: false, items};
		const encoded = encodeMessage(queue);
		expect(encoded.byteLength).toBe(3709);
		expect(encoded.byteLength).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
	});

	it('fits a 64-member Full state with real connection ids', () => {
		const encoded = encodeMessage(worstState(REAL_CONNECTION));
		expect(encoded.byteLength).toBe(3880);
		expect(encodeForSend(worstState(REAL_CONNECTION))).toEqual(encoded);
	});

	it('drops caps and qrev from a state that does not fit, then gives up', () => {
		const tooBig = worstState('x'.repeat(31));
		expect(encodeMessage(tooBig).byteLength).toBeGreaterThan(MAX_PAYLOAD_BYTES);
		const sent = encodeForSend(tooBig);
		expect(sent).not.toBeNull();
		const decoded = decodeMessage(sent ?? new Uint8Array());
		expect(decoded).toMatchObject({ok: true});
		if (decoded.ok && decoded.message.type === 'state') {
			expect(decoded.message.caps).toBeUndefined();
			expect(decoded.message.qrev).toBeUndefined();
		}
		const hopeless = worstState('x'.repeat(33));
		expect(encodeForSend(hopeless)).toBeNull();
		expect(encodeForSend({...QUEUE, items: []})).not.toBeNull();
	});
});

describe('userIdOf', () => {
	it('reads the user id from an identity', () => {
		expect(userIdOf('user_123_word-word')).toBe('123');
		expect(userIdOf('bot_1_a')).toBeNull();
	});
});

describe('mixed versions', () => {
	it('decodes Full state, host, hello and ack to the same MVP meaning', () => {
		const full: Array<WatchPartyMessage> = [
			{...STATE, caps: [...FULL_CAPS], hold: true, qrev: 4},
			{...STATE, type: 'host', host: 'user_2_b', gen: 4},
			{type: 'hello', sid: SID, caps: [...FULL_CAPS]},
			{type: 'ack', sid: SID, gen: 3, caps: [...FULL_CAPS]},
		];
		const mvpMeaning = [
			STATE,
			{...STATE, type: 'host', host: 'user_2_b', gen: 4},
			{type: 'hello', sid: SID},
			{type: 'ack', sid: SID, gen: 3},
		];
		full.forEach((message, index) => {
			expect(decodeMvp(encodeMessage(message))).toEqual({ok: true, message: mvpMeaning[index]});
		});
	});

	it('makes an MVP client drop every new message type before it reaches the session', () => {
		const full: Array<WatchPartyMessage> = [
			QUEUE,
			{type: 'queue-add', sid: SID, videoId: 'dQw4w9WgXcQ'},
			{type: 'queue-nack', sid: SID, videoId: 'dQw4w9WgXcQ', reason: 'full'},
			{type: 'control-request', sid: SID, gen: 3},
			{type: 'control-reply', sid: SID, gen: 3, reason: 'busy'},
			{type: 'buffering', sid: SID, gen: 3, waiting: true},
		];
		for (const message of full) {
			expect(decodeMvp(encodeMessage(message))).toEqual({ok: false, reason: 'type'});
		}
	});

	it('reads every MVP message the same way', () => {
		const mvp = [STATE, {type: 'hello'}, {type: 'ack', sid: SID, gen: 1}, {type: 'end', sid: SID, gen: 1}];
		for (const message of mvp) {
			expect(decodeMessage(bytes({v: 1, ...message}))).toEqual({ok: true, message});
		}
	});
});
