// SPDX-License-Identifier: AGPL-3.0-or-later

export const WATCH_PARTY_TOPIC = 'tt-watch-party';
export const PROTOCOL_VERSION = 1;
export const MAX_PAYLOAD_BYTES = 4096;
export const MAX_MEMBERS = 64;
export const MAX_IDENTITY_LENGTH = 128;
export const MAX_POSITION_SECONDS = 100_000_000;
export const MAX_GEN = 2_147_483_647;
export const GEN_MAX_STEP = 2;
export const MIN_RATE = 0.25;
export const MAX_RATE = 2;
const MAX_SENT_AT = 1e14;

export const SID_PATTERN = /^[A-Za-z0-9_-]{16}$/;
export const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
export const IDENTITY_PATTERN = /^user_\d{1,20}_[\x21-\x7e]{1,100}$/;

export interface StateFields {
	sid: string;
	gen: number;
	host: string;
	videoId: string;
	playing: boolean;
	position: number;
	rate: number;
	sentAt: number;
	members: Array<string>;
}

export interface StateMessage extends StateFields {
	type: 'state';
}

export interface HostMessage extends StateFields {
	type: 'host';
}

export interface HelloMessage {
	type: 'hello';
	sid?: string;
}

export interface SessionRefMessage {
	type: 'ack' | 'orphan' | 'end';
	sid: string;
	gen: number;
}

export type WatchPartyMessage = StateMessage | HostMessage | HelloMessage | SessionRefMessage;

export type DecodeResult =
	| {ok: true; message: WatchPartyMessage}
	| {ok: false; reason: 'size' | 'json' | 'version' | 'type' | 'field'};

export function isValidIdentity(value: unknown): value is string {
	return typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY_PATTERN.test(value);
}

export function isValidSid(value: unknown): value is string {
	return typeof value === 'string' && SID_PATTERN.test(value);
}

export function isValidVideoId(value: unknown): value is string {
	return typeof value === 'string' && VIDEO_ID_PATTERN.test(value);
}

export function isValidGen(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_GEN;
}

function isValidPosition(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_POSITION_SECONDS;
}

export function isValidRate(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= MIN_RATE && value <= MAX_RATE;
}

function isValidSentAt(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 && value < MAX_SENT_AT;
}

function readMembers(value: unknown): Array<string> | null {
	if (!Array.isArray(value) || value.length > MAX_MEMBERS) return null;
	const seen = new Set<string>();
	for (const entry of value) {
		if (!isValidIdentity(entry) || seen.has(entry)) return null;
		seen.add(entry);
	}
	return [...seen];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function own(record: Record<string, unknown>, key: string): unknown {
	return Object.hasOwn(record, key) ? record[key] : undefined;
}

function readStateFields(record: Record<string, unknown>): StateFields | null {
	const sid = own(record, 'sid');
	const gen = own(record, 'gen');
	const host = own(record, 'host');
	const videoId = own(record, 'videoId');
	const playing = own(record, 'playing');
	const position = own(record, 'position');
	const rate = own(record, 'rate');
	const sentAt = own(record, 'sentAt');
	const members = readMembers(own(record, 'members'));
	if (
		!isValidSid(sid) ||
		!isValidGen(gen) ||
		!isValidIdentity(host) ||
		!isValidVideoId(videoId) ||
		typeof playing !== 'boolean' ||
		!isValidPosition(position) ||
		!isValidRate(rate) ||
		!isValidSentAt(sentAt) ||
		members === null
	) {
		return null;
	}
	return {sid, gen, host, videoId, playing, position, rate, sentAt, members};
}

export function decodeMessage(payload: Uint8Array): DecodeResult {
	if (payload.byteLength > MAX_PAYLOAD_BYTES) return {ok: false, reason: 'size'};
	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(payload));
	} catch {
		return {ok: false, reason: 'json'};
	}
	if (!isPlainObject(parsed)) return {ok: false, reason: 'json'};
	if (own(parsed, 'v') !== PROTOCOL_VERSION) return {ok: false, reason: 'version'};
	const type = own(parsed, 'type');
	switch (type) {
		case 'state':
		case 'host': {
			const fields = readStateFields(parsed);
			if (!fields) return {ok: false, reason: 'field'};
			return {ok: true, message: {type, ...fields}};
		}
		case 'hello': {
			const sid = own(parsed, 'sid');
			if (sid === undefined) return {ok: true, message: {type}};
			if (!isValidSid(sid)) return {ok: false, reason: 'field'};
			return {ok: true, message: {type, sid}};
		}
		case 'ack':
		case 'orphan':
		case 'end': {
			const sid = own(parsed, 'sid');
			const gen = own(parsed, 'gen');
			if (!isValidSid(sid) || !isValidGen(gen)) return {ok: false, reason: 'field'};
			return {ok: true, message: {type, sid, gen}};
		}
		default:
			return {ok: false, reason: 'type'};
	}
}

export function encodeMessage(message: WatchPartyMessage): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(JSON.stringify({v: PROTOCOL_VERSION, ...message}));
}

export function createSid(randomBytes: (length: number) => Uint8Array): string {
	const bytes = randomBytes(12);
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const RATE_LIMIT_PER_SECOND = 20;
export const RATE_LIMIT_BURST = 40;

export class SenderRateLimiter {
	private readonly buckets = new Map<string, {tokens: number; at: number}>();

	allow(sender: string, now: number): boolean {
		const bucket = this.buckets.get(sender);
		if (!bucket) {
			this.buckets.set(sender, {tokens: RATE_LIMIT_BURST - 1, at: now});
			return true;
		}
		const elapsed = Math.max(0, now - bucket.at) / 1000;
		bucket.tokens = Math.min(RATE_LIMIT_BURST, bucket.tokens + elapsed * RATE_LIMIT_PER_SECOND);
		bucket.at = now;
		if (bucket.tokens < 1) return false;
		bucket.tokens -= 1;
		return true;
	}

	forget(sender: string): void {
		this.buckets.delete(sender);
	}

	clear(): void {
		this.buckets.clear();
	}
}
