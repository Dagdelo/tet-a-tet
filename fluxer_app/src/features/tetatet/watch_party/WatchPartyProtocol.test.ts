// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	createSid,
	decodeMessage,
	encodeMessage,
	MAX_GEN,
	MAX_MEMBERS,
	MAX_PAYLOAD_BYTES,
	SenderRateLimiter,
	type StateMessage,
} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {describe, expect, it} from 'vitest';

const STATE: StateMessage = {
	type: 'state',
	sid: 'AAAAAAAAAAAAAAAA',
	gen: 3,
	host: 'user_1_a',
	videoId: 'dQw4w9WgXcQ',
	playing: true,
	position: 61.2,
	rate: 1,
	sentAt: 1798500000000,
	members: ['user_1_a', 'user_2_b'],
};

function bytes(value: unknown): Uint8Array {
	return new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
}

function decodeWith(overrides: Record<string, unknown>) {
	return decodeMessage(bytes({v: 1, ...STATE, ...overrides}));
}

describe('encode and decode', () => {
	it('round-trips every message type', () => {
		const messages = [
			STATE,
			{...STATE, type: 'host' as const, host: 'user_2_b', gen: 4},
			{type: 'hello' as const},
			{type: 'hello' as const, sid: STATE.sid},
			{type: 'ack' as const, sid: STATE.sid, gen: 3},
			{type: 'orphan' as const, sid: STATE.sid, gen: 3},
			{type: 'end' as const, sid: STATE.sid, gen: 3},
		];
		for (const message of messages) {
			expect(decodeMessage(encodeMessage(message))).toEqual({ok: true, message});
		}
	});

	it('ignores unknown fields and builds a fresh object', () => {
		const result = decodeWith({extra: 'x'});
		expect(result).toEqual({ok: true, message: STATE});
	});

	it('drops oversized payloads before parsing', () => {
		const payload = new Uint8Array(MAX_PAYLOAD_BYTES + 1).fill(0x20);
		expect(decodeMessage(payload)).toEqual({ok: false, reason: 'size'});
	});

	it('rejects junk, arrays, invalid utf-8 and wrong versions', () => {
		expect(decodeMessage(bytes('not json'))).toMatchObject({ok: false, reason: 'json'});
		expect(decodeMessage(bytes('[1,2]'))).toMatchObject({ok: false, reason: 'json'});
		expect(decodeMessage(bytes('null'))).toMatchObject({ok: false, reason: 'json'});
		expect(decodeMessage(new Uint8Array([0xff, 0xfe]))).toMatchObject({ok: false, reason: 'json'});
		expect(decodeWith({v: 2})).toMatchObject({ok: false, reason: 'version'});
		expect(decodeWith({v: '1'})).toMatchObject({ok: false, reason: 'version'});
		expect(decodeWith({type: 'queue'})).toMatchObject({ok: false, reason: 'type'});
	});

	it('rejects bad state fields', () => {
		const bad: Array<Record<string, unknown>> = [
			{sid: 'short'},
			{sid: 'AAAAAAAAAAAAAAA!'},
			{gen: 0},
			{gen: 1.5},
			{gen: MAX_GEN + 1},
			{gen: '3'},
			{host: 'bot_1_a'},
			{host: `user_1_${'a'.repeat(101)}`},
			{host: 'user_1_a b'},
			{videoId: 'dQw4w9WgXc'},
			{videoId: 'dQw4w9WgXcQQ'},
			{videoId: 'dQw4w9WgXc"'},
			{playing: 'true'},
			{position: -1},
			{position: 'NaN'},
			{position: 1e9},
			{rate: 0.1},
			{rate: 3},
			{sentAt: 0},
			{sentAt: 1.5},
			{members: ['user_1_a', 'user_1_a']},
			{members: 'user_1_a'},
			{members: ['nope']},
			{members: Array.from({length: MAX_MEMBERS + 1}, (_, i) => `user_${i}_x`)},
		];
		for (const overrides of bad) {
			expect(decodeWith(overrides), JSON.stringify(overrides)).toMatchObject({ok: false, reason: 'field'});
		}
	});

	it('rejects NaN and Infinity written as numbers', () => {
		const text = JSON.stringify({v: 1, ...STATE}).replace('61.2', '1e999');
		expect(decodeMessage(bytes(text))).toMatchObject({ok: false, reason: 'field'});
	});

	it('does not read inherited or __proto__ keys', () => {
		const text = `{"v":1,"type":"ack","__proto__":{"sid":"AAAAAAAAAAAAAAAA","gen":1}}`;
		expect(decodeMessage(bytes(text))).toMatchObject({ok: false, reason: 'field'});
		const proto = `{"v":1,"type":"ack","sid":"AAAAAAAAAAAAAAAA","gen":1,"__proto__":{"x":1}}`;
		const result = decodeMessage(bytes(proto));
		expect(result).toEqual({ok: true, message: {type: 'ack', sid: 'AAAAAAAAAAAAAAAA', gen: 1}});
	});

	it('validates hello and session references', () => {
		expect(decodeMessage(bytes({v: 1, type: 'hello', sid: 'bad'}))).toMatchObject({ok: false});
		expect(decodeMessage(bytes({v: 1, type: 'end', sid: STATE.sid}))).toMatchObject({ok: false});
		expect(decodeMessage(bytes({v: 1, type: 'ack', gen: 1}))).toMatchObject({ok: false});
	});
});

describe('createSid', () => {
	it('makes a 16 character base64url id from 12 bytes', () => {
		const sid = createSid(() => new Uint8Array(12).fill(0xfb));
		expect(sid).toMatch(/^[A-Za-z0-9_-]{16}$/);
		expect(sid).toBe('-_v7-_v7-_v7-_v7');
	});
});

describe('SenderRateLimiter', () => {
	it('allows a burst of 40, then 20 per second, per sender', () => {
		const limiter = new SenderRateLimiter();
		let allowed = 0;
		for (let i = 0; i < 100; i++) if (limiter.allow('user_1_a', 1000)) allowed++;
		expect(allowed).toBe(40);
		expect(limiter.allow('user_2_b', 1000)).toBe(true);
		allowed = 0;
		for (let i = 0; i < 100; i++) if (limiter.allow('user_1_a', 2000)) allowed++;
		expect(allowed).toBe(20);
	});
});
