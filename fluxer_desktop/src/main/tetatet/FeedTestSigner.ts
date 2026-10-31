// SPDX-License-Identifier: AGPL-3.0-or-later

// Test helper: throwaway Ed25519 keys and signature files in the publish-desktop format.

import {generateKeyPairSync, type KeyObject, sign} from 'node:crypto';
import {sha256Hex} from '@electron/main/tetatet/FeedVerifier';

export interface TestKey {
	readonly id: string;
	readonly publicKey: string;
	readonly privateKey: KeyObject;
}

export function makeTestKey(id: string): TestKey {
	const {publicKey, privateKey} = generateKeyPairSync('ed25519');
	const spki = publicKey.export({format: 'der', type: 'spki'});
	return {id, publicKey: spki.subarray(spki.length - 32).toString('base64'), privateKey};
}

export interface SignOptions {
	readonly ch?: string;
	readonly target?: string;
	readonly name?: string;
	readonly build?: string;
	readonly ts?: number;
	readonly sha256?: string;
	readonly keyId?: string;
}

export function signFeed(key: TestKey, bytes: Uint8Array, options: SignOptions & {readonly build: string}): string {
	const payload = [
		'tetatet-feed v1',
		`ch=${options.ch ?? 'stable'}`,
		`target=${options.target ?? 'win32/x64'}`,
		`name=${options.name ?? 'releases.win.json'}`,
		`build=${options.build}`,
		`ts=${options.ts ?? 1762344000}`,
		`sha256=${options.sha256 ?? sha256Hex(bytes)}`,
	].join('\n');
	const sig = sign(null, Buffer.from(payload, 'utf8'), key.privateKey).toString('base64');
	return JSON.stringify({v: 1, key_id: options.keyId ?? key.id, payload, sig});
}

export function encode(value: unknown): Uint8Array {
	return Buffer.from(JSON.stringify(value), 'utf8');
}
