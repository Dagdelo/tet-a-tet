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
export const MAX_CAPS = 8;
export const MAX_QUEUE_ITEMS = 50;
const MAX_SENT_AT = 1e14;

export const SID_PATTERN = /^[A-Za-z0-9_-]{16}$/;
export const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
export const IDENTITY_PATTERN = /^user_\d{1,20}_[\x21-\x7e]{1,100}$/;
const USER_ID_PATTERN = /^\d{1,20}$/;
const CAP_PATTERN = /^[a-z-]{1,16}$/;

export type Capability = 'queue' | 'control' | 'hold';
const KNOWN_CAPS: ReadonlySet<string> = new Set<Capability>(['queue', 'control', 'hold']);
// What this client supports. An MVP client sends no caps at all.
export const FULL_CAPS: ReadonlyArray<Capability> = ['queue', 'control', 'hold'];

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
	caps?: Array<Capability>;
	// Present only while the host holds everyone for buffering.
	hold?: true;
	qrev?: number;
}

export interface HostMessage extends StateFields {
	type: 'host';
}

export interface HelloMessage {
	type: 'hello';
	sid?: string;
	caps?: Array<Capability>;
}

export interface AckMessage {
	type: 'ack';
	sid: string;
	gen: number;
	caps?: Array<Capability>;
}

export interface SessionRefMessage {
	type: 'orphan' | 'end';
	sid: string;
	gen: number;
}

export interface QueueItem {
	videoId: string;
	// The adder's user id, only used to show a name.
	by: string;
	start?: number;
}

export interface QueueMessage {
	type: 'queue';
	sid: string;
	gen: number;
	qrev: number;
	autoplay: boolean;
	items: Array<QueueItem>;
}

export interface QueueAddMessage {
	type: 'queue-add';
	sid: string;
	videoId: string;
	start?: number;
}

export type QueueNackReason = 'full' | 'duplicate' | 'limit' | 'rate';

export interface QueueNackMessage {
	type: 'queue-nack';
	sid: string;
	videoId: string;
	reason: QueueNackReason;
}

export interface ControlRequestMessage {
	type: 'control-request';
	sid: string;
	gen: number;
}

export type ControlReplyReason = 'declined' | 'expired' | 'busy';

export interface ControlReplyMessage {
	type: 'control-reply';
	sid: string;
	gen: number;
	reason: ControlReplyReason;
}

export interface BufferingMessage {
	type: 'buffering';
	sid: string;
	gen: number;
	waiting: boolean;
}

export type WatchPartyMessage =
	| StateMessage
	| HostMessage
	| HelloMessage
	| AckMessage
	| SessionRefMessage
	| QueueMessage
	| QueueAddMessage
	| QueueNackMessage
	| ControlRequestMessage
	| ControlReplyMessage
	| BufferingMessage;

export type DecodeResult =
	| {ok: true; message: WatchPartyMessage}
	| {ok: false; reason: 'size' | 'json' | 'version' | 'type' | 'field'};

const QUEUE_NACK_REASONS: ReadonlySet<string> = new Set<QueueNackReason>(['full', 'duplicate', 'limit', 'rate']);
const CONTROL_REPLY_REASONS: ReadonlySet<string> = new Set<ControlReplyReason>(['declined', 'expired', 'busy']);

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

function isValidQrev(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_GEN;
}

export function isValidStart(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_POSITION_SECONDS;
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

// The user id inside a `user_<id>_<connection>` identity. Limits that have to survive a
// reconnect or a second device are keyed on it.
export function userIdOf(identity: string): string | null {
	const match = /^user_(\d{1,20})_/.exec(identity);
	return match ? match[1] : null;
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

// undefined: the field is absent. null: it breaks a rule. Unknown capability strings are left
// out of the result, so a newer client can announce more without being dropped.
function readCaps(value: unknown): Array<Capability> | undefined | null {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.length > MAX_CAPS) return null;
	const seen = new Set<string>();
	for (const entry of value) {
		if (typeof entry !== 'string' || !CAP_PATTERN.test(entry) || seen.has(entry)) return null;
		seen.add(entry);
	}
	return [...seen].filter((entry): entry is Capability => KNOWN_CAPS.has(entry));
}

function readQueueItems(value: unknown): Array<QueueItem> | null {
	if (!Array.isArray(value) || value.length > MAX_QUEUE_ITEMS) return null;
	const items: Array<QueueItem> = [];
	const seen = new Set<string>();
	for (const entry of value) {
		if (!isPlainObject(entry)) return null;
		const videoId = own(entry, 'videoId');
		const by = own(entry, 'by');
		const start = own(entry, 'start');
		if (!isValidVideoId(videoId) || seen.has(videoId)) return null;
		if (typeof by !== 'string' || !USER_ID_PATTERN.test(by)) return null;
		if (start !== undefined && !isValidStart(start)) return null;
		seen.add(videoId);
		items.push(start === undefined ? {videoId, by} : {videoId, by, start});
	}
	return items;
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

function readSessionRef(record: Record<string, unknown>): {sid: string; gen: number} | null {
	const sid = own(record, 'sid');
	const gen = own(record, 'gen');
	return isValidSid(sid) && isValidGen(gen) ? {sid, gen} : null;
}

const FIELD_ERROR: DecodeResult = {ok: false, reason: 'field'};

function decodeRecord(type: unknown, record: Record<string, unknown>): DecodeResult {
	switch (type) {
		case 'state': {
			const fields = readStateFields(record);
			const caps = readCaps(own(record, 'caps'));
			const hold = own(record, 'hold');
			const qrev = own(record, 'qrev');
			if (!fields || caps === null) return FIELD_ERROR;
			if (hold !== undefined && typeof hold !== 'boolean') return FIELD_ERROR;
			if (qrev !== undefined && !isValidQrev(qrev)) return FIELD_ERROR;
			const message: StateMessage = {type, ...fields};
			if (caps !== undefined) message.caps = caps;
			if (hold === true) message.hold = true;
			if (qrev !== undefined) message.qrev = qrev;
			return {ok: true, message};
		}
		case 'host': {
			// The old host sends this and names someone else, so caps on it would describe the
			// wrong client. They are not read.
			const fields = readStateFields(record);
			if (!fields) return FIELD_ERROR;
			return {ok: true, message: {type, ...fields}};
		}
		case 'hello': {
			const sid = own(record, 'sid');
			const caps = readCaps(own(record, 'caps'));
			if (caps === null || (sid !== undefined && !isValidSid(sid))) return FIELD_ERROR;
			const message: HelloMessage = {type};
			if (sid !== undefined) message.sid = sid;
			if (caps !== undefined) message.caps = caps;
			return {ok: true, message};
		}
		case 'ack': {
			const ref = readSessionRef(record);
			const caps = readCaps(own(record, 'caps'));
			if (!ref || caps === null) return FIELD_ERROR;
			return {ok: true, message: caps === undefined ? {type, ...ref} : {type, ...ref, caps}};
		}
		case 'orphan':
		case 'end':
		case 'control-request': {
			const ref = readSessionRef(record);
			if (!ref) return FIELD_ERROR;
			return {ok: true, message: {type, ...ref}};
		}
		case 'queue': {
			const ref = readSessionRef(record);
			const qrev = own(record, 'qrev');
			const autoplay = own(record, 'autoplay');
			const items = readQueueItems(own(record, 'items'));
			if (!ref || !isValidQrev(qrev) || typeof autoplay !== 'boolean' || !items) return FIELD_ERROR;
			return {ok: true, message: {type, ...ref, qrev, autoplay, items}};
		}
		case 'queue-add': {
			const sid = own(record, 'sid');
			const videoId = own(record, 'videoId');
			const start = own(record, 'start');
			if (!isValidSid(sid) || !isValidVideoId(videoId)) return FIELD_ERROR;
			if (start !== undefined && !isValidStart(start)) return FIELD_ERROR;
			return {ok: true, message: start === undefined ? {type, sid, videoId} : {type, sid, videoId, start}};
		}
		case 'queue-nack': {
			const sid = own(record, 'sid');
			const videoId = own(record, 'videoId');
			const reason = own(record, 'reason');
			if (!isValidSid(sid) || !isValidVideoId(videoId)) return FIELD_ERROR;
			if (typeof reason !== 'string' || !QUEUE_NACK_REASONS.has(reason)) return FIELD_ERROR;
			return {ok: true, message: {type, sid, videoId, reason: reason as QueueNackReason}};
		}
		case 'control-reply': {
			const ref = readSessionRef(record);
			const reason = own(record, 'reason');
			if (!ref || typeof reason !== 'string' || !CONTROL_REPLY_REASONS.has(reason)) return FIELD_ERROR;
			return {ok: true, message: {type, ...ref, reason: reason as ControlReplyReason}};
		}
		case 'buffering': {
			const ref = readSessionRef(record);
			const waiting = own(record, 'waiting');
			if (!ref || typeof waiting !== 'boolean') return FIELD_ERROR;
			return {ok: true, message: {type, ...ref, waiting}};
		}
		default:
			return {ok: false, reason: 'type'};
	}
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
	return decodeRecord(own(parsed, 'type'), parsed);
}

export function encodeMessage(message: WatchPartyMessage): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(JSON.stringify({v: PROTOCOL_VERSION, ...message}));
}

// Encodes for the wire, or returns null for a message every receiver would drop as too big.
// A `state` that doesn't fit loses its optional Full fields first.
export function encodeForSend(message: WatchPartyMessage): Uint8Array<ArrayBuffer> | null {
	const bytes = encodeMessage(message);
	if (bytes.byteLength <= MAX_PAYLOAD_BYTES) return bytes;
	if (message.type !== 'state' || (message.caps === undefined && message.qrev === undefined)) return null;
	const {caps: _caps, qrev: _qrev, ...rest} = message;
	const smaller = encodeMessage(rest);
	return smaller.byteLength <= MAX_PAYLOAD_BYTES ? smaller : null;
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
