// SPDX-License-Identifier: AGPL-3.0-or-later

// Checks a signed feed file (`latest` or `releases.win.json`) the way tetatet/docs/updater.md section 4.2
// describes: Ed25519 signature from a baked key, sha256 of the bytes, channel/target/name binding, build
// binding, no rollback, and every URL on pkgs.tetatet.app.br. No Electron imports, so tests run in Node.

import {createHash, createPublicKey, type KeyObject, verify} from 'node:crypto';

export const FEED_HOST = 'pkgs.tetatet.app.br';
export const FEED_ORIGIN = `https://${FEED_HOST}`;

export type FeedChannel = 'stable' | 'test';
export type FeedTarget = 'win32/x64' | 'linux/x64';
export type FeedName = 'latest' | 'releases.win.json';

export interface FeedPayload {
	readonly ch: string;
	readonly target: string;
	readonly name: string;
	readonly build: string;
	readonly ts: number;
	readonly sha256: string;
}

export interface AcceptedFeed {
	readonly ts: number;
	readonly build: string;
}

export type FeedRejection =
	| 'malformed-signature'
	| 'unknown-key'
	| 'bad-signature'
	| 'hash-mismatch'
	| 'wrong-channel'
	| 'wrong-target'
	| 'wrong-name'
	| 'malformed-feed'
	| 'build-mismatch'
	| 'replayed-feed'
	| 'off-host-url';

export interface LatestFile {
	readonly name: string;
	readonly url: string;
	readonly sha256: string;
	readonly size: number;
}

export interface LatestDocument {
	readonly version: string;
	readonly release: string | null;
	readonly files: Readonly<Record<string, LatestFile>>;
}

export interface ReleaseAsset {
	readonly PackageId: string;
	readonly Version: string;
	readonly Type: string;
	readonly FileName: string;
	readonly SHA256: string;
	readonly Size: number;
}

export interface ReleasesDocument {
	readonly assets: ReadonlyArray<ReleaseAsset>;
	// TetatetContentSha256: full package FileName to its content digest (NupkgDigest.ts). A package that
	// Velopack rebuilds from deltas is checked against it, since the rebuild never matches byte for byte.
	readonly contentSha256: ReadonlyMap<string, string>;
}

interface FeedDocuments {
	readonly latest: LatestDocument;
	readonly 'releases.win.json': ReleasesDocument;
}

export type FeedVerification<N extends FeedName> =
	| {
			readonly ok: true;
			readonly payload: FeedPayload;
			readonly document: FeedDocuments[N];
			readonly accepted: AcceptedFeed;
	  }
	| {readonly ok: false; readonly reason: FeedRejection; readonly detail: string};

export interface FeedVerificationInput<N extends FeedName> {
	readonly name: N;
	readonly bytes: Uint8Array;
	readonly signature: string;
	readonly channel: FeedChannel;
	readonly target: FeedTarget;
	readonly keys: Readonly<Record<string, string>>;
	readonly lastAccepted: AcceptedFeed | null;
}

const PAYLOAD_HEADER = 'tetatet-feed v1';
const PAYLOAD_FIELDS = ['ch', 'target', 'name', 'build', 'ts', 'sha256'] as const;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const BUILD_PATTERN = /^\d+(?:\.\d+)*$/u;
const TS_PATTERN = /^\d{1,12}$/u;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function isRecord(value: unknown): value is Record<string, unknown> {
	return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function compareBuildVersions(left: string, right: string): number {
	if (!BUILD_PATTERN.test(left) || !BUILD_PATTERN.test(right)) {
		throw new Error(`Not a build version: ${JSON.stringify(left)} or ${JSON.stringify(right)}`);
	}
	const a = left.split('.').map(BigInt);
	const b = right.split('.').map(BigInt);
	for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
		const x = a[index] ?? 0n;
		const y = b[index] ?? 0n;
		if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

export function isBuildVersion(value: unknown): value is string {
	return typeof value === 'string' && BUILD_PATTERN.test(value);
}

export function sha256Hex(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

export function parseFeedPayload(payload: string): FeedPayload | null {
	const lines = payload.split('\n');
	if (lines.length !== PAYLOAD_FIELDS.length + 1 || lines[0] !== PAYLOAD_HEADER) {
		return null;
	}
	const values: Record<string, string> = {};
	for (const [index, field] of PAYLOAD_FIELDS.entries()) {
		const line = lines[index + 1];
		const prefix = `${field}=`;
		if (!line.startsWith(prefix)) return null;
		values[field] = line.slice(prefix.length);
	}
	if (!isBuildVersion(values.build) || !TS_PATTERN.test(values.ts) || !SHA256_PATTERN.test(values.sha256)) {
		return null;
	}
	return {
		ch: values.ch,
		target: values.target,
		name: values.name,
		build: values.build,
		ts: Number(values.ts),
		sha256: values.sha256,
	};
}

interface SignatureFile {
	readonly keyId: string;
	readonly payload: string;
	readonly sig: Buffer;
}

function parseSignatureFile(text: string): SignatureFile | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (
		!isRecord(parsed) ||
		parsed.v !== 1 ||
		typeof parsed.key_id !== 'string' ||
		typeof parsed.payload !== 'string' ||
		typeof parsed.sig !== 'string'
	) {
		return null;
	}
	const sig = Buffer.from(parsed.sig, 'base64');
	if (sig.length !== 64) return null;
	return {keyId: parsed.key_id, payload: parsed.payload, sig};
}

const keyCache = new Map<string, KeyObject>();

function importPublicKey(base64: string): KeyObject {
	const cached = keyCache.get(base64);
	if (cached != null) return cached;
	const raw = Buffer.from(base64, 'base64');
	if (raw.length !== 32) {
		throw new Error('An Ed25519 public key must be 32 bytes');
	}
	const key = createPublicKey({key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki'});
	keyCache.set(base64, key);
	return key;
}

export function isFeedUrl(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	return url.protocol === 'https:' && url.host === FEED_HOST && url.username === '' && url.password === '';
}

export function isBareFileName(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length > 0 &&
		value !== '.' &&
		value !== '..' &&
		!/[/\\:]/u.test(value) &&
		![...value].some((char) => char.charCodeAt(0) < 0x20)
	);
}

type DocumentResult<T> =
	| {readonly ok: true; readonly document: T; readonly build: string}
	| {readonly ok: false; readonly reason: FeedRejection; readonly detail: string};

function parseLatestDocument(json: unknown): DocumentResult<LatestDocument> {
	if (!isRecord(json) || !isBuildVersion(json.version)) {
		return {ok: false, reason: 'malformed-feed', detail: 'latest has no build version'};
	}
	const files: Record<string, LatestFile> = {};
	const rawFiles = json.files ?? {};
	if (!isRecord(rawFiles)) {
		return {ok: false, reason: 'malformed-feed', detail: 'latest files is not an object'};
	}
	for (const [key, entry] of Object.entries(rawFiles)) {
		if (!isRecord(entry)) {
			return {ok: false, reason: 'malformed-feed', detail: `latest files.${key} is not an object`};
		}
		if (!isFeedUrl(entry.url)) {
			return {ok: false, reason: 'off-host-url', detail: `latest files.${key}.url is not on ${FEED_HOST}`};
		}
		const sha256 = typeof entry.sha256 === 'string' ? entry.sha256.toLowerCase() : '';
		if (
			!SHA256_PATTERN.test(sha256) ||
			typeof entry.size !== 'number' ||
			!Number.isSafeInteger(entry.size) ||
			entry.size <= 0 ||
			typeof entry.name !== 'string'
		) {
			return {ok: false, reason: 'malformed-feed', detail: `latest files.${key} lacks name, sha256 or size`};
		}
		files[key] = {name: entry.name, url: entry.url, sha256, size: entry.size};
	}
	const release = typeof json.release === 'string' && /^v\d[\w.-]{0,40}$/u.test(json.release) ? json.release : null;
	return {ok: true, document: {version: json.version, release, files}, build: json.version};
}

function parseReleasesDocument(json: unknown): DocumentResult<ReleasesDocument> {
	if (!isRecord(json) || !Array.isArray(json.Assets)) {
		return {ok: false, reason: 'malformed-feed', detail: 'releases.win.json has no Assets array'};
	}
	const assets: Array<ReleaseAsset> = [];
	let highestFull: string | null = null;
	for (const entry of json.Assets) {
		if (!isRecord(entry)) {
			return {ok: false, reason: 'malformed-feed', detail: 'an asset is not an object'};
		}
		if (!isBareFileName(entry.FileName)) {
			return {
				ok: false,
				reason: 'off-host-url',
				detail: `asset FileName ${JSON.stringify(entry.FileName)} is not bare`,
			};
		}
		const sha256 = typeof entry.SHA256 === 'string' ? entry.SHA256.toLowerCase() : '';
		if (
			typeof entry.PackageId !== 'string' ||
			!isBuildVersion(entry.Version) ||
			(entry.Type !== 'Full' && entry.Type !== 'Delta') ||
			!SHA256_PATTERN.test(sha256) ||
			typeof entry.Size !== 'number' ||
			!Number.isSafeInteger(entry.Size) ||
			entry.Size <= 0
		) {
			return {ok: false, reason: 'malformed-feed', detail: `asset ${entry.FileName} is incomplete`};
		}
		assets.push({
			PackageId: entry.PackageId,
			Version: entry.Version,
			Type: entry.Type,
			FileName: entry.FileName,
			SHA256: sha256,
			Size: entry.Size,
		});
		if (entry.Type === 'Full' && (highestFull == null || compareBuildVersions(entry.Version, highestFull) > 0)) {
			highestFull = entry.Version;
		}
	}
	if (highestFull == null) {
		return {ok: false, reason: 'malformed-feed', detail: 'releases.win.json lists no Full package'};
	}
	const rawDigests = json.TetatetContentSha256 ?? {};
	if (!isRecord(rawDigests)) {
		return {ok: false, reason: 'malformed-feed', detail: 'TetatetContentSha256 is not an object'};
	}
	const contentSha256 = new Map<string, string>();
	for (const [fileName, digest] of Object.entries(rawDigests)) {
		if (!isBareFileName(fileName) || typeof digest !== 'string' || !SHA256_PATTERN.test(digest)) {
			return {
				ok: false,
				reason: 'malformed-feed',
				detail: `TetatetContentSha256 entry ${JSON.stringify(fileName)} is malformed`,
			};
		}
		contentSha256.set(fileName, digest);
	}
	return {ok: true, document: {assets, contentSha256}, build: highestFull};
}

function reject<N extends FeedName>(reason: FeedRejection, detail: string): FeedVerification<N> {
	return {ok: false, reason, detail};
}

export function verifyFeedFile<N extends FeedName>(input: FeedVerificationInput<N>): FeedVerification<N> {
	const signature = parseSignatureFile(input.signature);
	if (signature == null) {
		return reject('malformed-signature', `${input.name}.sig is not a v1 signature file`);
	}
	// 1. A baked key, and the signature verifies over the payload.
	const keyBase64 = Object.hasOwn(input.keys, signature.keyId) ? input.keys[signature.keyId] : undefined;
	if (keyBase64 == null) {
		return reject('unknown-key', `key ${JSON.stringify(signature.keyId)} is not baked into this build`);
	}
	let valid: boolean;
	try {
		valid = verify(null, Buffer.from(signature.payload, 'utf8'), importPublicKey(keyBase64), signature.sig);
	} catch (error) {
		return reject('bad-signature', `signature check threw: ${String(error)}`);
	}
	if (!valid) {
		return reject('bad-signature', `${input.name}.sig does not verify with ${signature.keyId}`);
	}
	const payload = parseFeedPayload(signature.payload);
	if (payload == null) {
		return reject('malformed-signature', `${input.name}.sig carries a malformed payload`);
	}
	// 2. The bytes we fetched are the bytes that were signed.
	const digest = sha256Hex(input.bytes);
	if (digest !== payload.sha256) {
		return reject('hash-mismatch', `${input.name} sha256 ${digest} differs from the signed ${payload.sha256}`);
	}
	// 3. Channel, target and file name.
	if (payload.ch !== input.channel) {
		return reject('wrong-channel', `signed for channel ${payload.ch}, this build is ${input.channel}`);
	}
	if (payload.target !== input.target) {
		return reject('wrong-target', `signed for ${payload.target}, this build is ${input.target}`);
	}
	if (payload.name !== input.name) {
		return reject('wrong-name', `signed for ${payload.name}, fetched ${input.name}`);
	}
	let json: unknown;
	try {
		json = JSON.parse(Buffer.from(input.bytes).toString('utf8'));
	} catch {
		return reject('malformed-feed', `${input.name} is not JSON`);
	}
	// 6 (done while parsing). Every URL is https on the feed host; Velopack file names are bare.
	const parsed = input.name === 'latest' ? parseLatestDocument(json) : parseReleasesDocument(json);
	if (!parsed.ok) {
		return reject(parsed.reason, parsed.detail);
	}
	// 4. The signed build is the build inside the file.
	if (parsed.build !== payload.build) {
		return reject('build-mismatch', `signed build ${payload.build}, file says ${parsed.build}`);
	}
	// 5. Never older than what this install already accepted.
	const last = input.lastAccepted;
	if (last != null) {
		if (payload.ts < last.ts) {
			return reject('replayed-feed', `signed at ${payload.ts}, already accepted ${last.ts}`);
		}
		if (isBuildVersion(last.build) && compareBuildVersions(payload.build, last.build) < 0) {
			return reject('replayed-feed', `build ${payload.build} is older than the accepted ${last.build}`);
		}
	}
	return {
		ok: true,
		payload,
		document: parsed.document as FeedDocuments[N],
		accepted: {ts: payload.ts, build: payload.build},
	};
}

export interface VelopackAssetLike {
	readonly Version: string;
	readonly Type: string;
	readonly FileName: string;
	readonly SHA256: string;
	readonly Size: number;
}

export interface UpdateInfoLike {
	readonly TargetFullRelease: VelopackAssetLike;
	readonly DeltasToTarget: ReadonlyArray<VelopackAssetLike>;
}

export type CrossCheck = {readonly ok: true} | {readonly ok: false; readonly detail: string};

// Velopack fetches releases.win.json on its own, so what it decided to download must match the copy we
// verified, asset by asset.
export function crossCheckUpdateInfo(
	info: UpdateInfoLike,
	verified: ReleasesDocument,
	signedBuild: string,
): CrossCheck {
	if (info.TargetFullRelease.Type !== 'Full') {
		return {ok: false, detail: `target ${info.TargetFullRelease.FileName} is not a Full package`};
	}
	if (info.TargetFullRelease.Version !== signedBuild) {
		return {ok: false, detail: `target ${info.TargetFullRelease.Version} is not the signed build ${signedBuild}`};
	}
	for (const asset of [info.TargetFullRelease, ...info.DeltasToTarget]) {
		const match = verified.assets.find((entry) => entry.FileName === asset.FileName);
		if (match == null) {
			return {ok: false, detail: `${asset.FileName} is not in the verified feed`};
		}
		const sha256 = typeof asset.SHA256 === 'string' ? asset.SHA256.toLowerCase() : '';
		if (
			match.Version !== asset.Version ||
			match.Type !== asset.Type ||
			match.Size !== asset.Size ||
			sha256.length === 0 ||
			match.SHA256 !== sha256
		) {
			return {ok: false, detail: `${asset.FileName} differs from the verified feed`};
		}
	}
	return {ok: true};
}
