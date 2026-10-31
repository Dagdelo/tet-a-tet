// SPDX-License-Identifier: AGPL-3.0-or-later

import {createHash} from 'node:crypto';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {encode, makeTestKey, type SignOptions, signFeed} from '@electron/main/tetatet/FeedTestSigner';
import {FEED_ORIGIN, type FeedTarget} from '@electron/main/tetatet/FeedVerifier';
import {UpdateHashMismatchError, type UpdateOffer} from '@electron/main/tetatet/ShellUpdater';
import {
	AppImageBackend,
	SignedFeed,
	UpdateStateFile,
	VelopackBackend,
	type VelopackManagerLike,
} from '@electron/main/tetatet/ShellUpdaterBackends';
import type {UpdateInfo, VelopackAsset} from 'velopack';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

const key = makeTestKey('tk1');
const keys = {tk1: key.publicKey};
const logger = {info: () => {}, warn: () => {}, error: () => {}};
const OLD = '2026.1030.191651';
const NEW = '2026.1105.120000';
const PACKAGE = Buffer.from('the rebuilt full package');
const DELTA = Buffer.from('a delta');

function sha256(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function asset(type: 'Full' | 'Delta', bytes: Uint8Array): VelopackAsset {
	return {
		PackageId: 'tetatet_desktop',
		Version: NEW,
		Type: type,
		FileName: `tetatet_desktop-${NEW}-${type === 'Full' ? 'full' : 'delta'}.nupkg`,
		SHA1: '',
		SHA256: sha256(bytes).toUpperCase(),
		Size: bytes.byteLength,
		NotesMarkdown: '',
		NotesHtml: '',
	};
}

const FULL_ASSET = asset('Full', PACKAGE);
const DELTA_ASSET = asset('Delta', DELTA);
const INFO: UpdateInfo = {TargetFullRelease: FULL_ASSET, DeltasToTarget: [DELTA_ASSET], IsDowngrade: false};
const RELEASES = {Assets: [FULL_ASSET, DELTA_ASSET]};

class FeedServer {
	readonly files = new Map<string, Uint8Array>();

	put(target: FeedTarget, name: string, document: unknown, sign: SignOptions & {build: string}): void {
		const bytes = encode(document);
		const base = `${FEED_ORIGIN}/desktop/stable/${target}`;
		this.files.set(`${base}/${name}`, bytes);
		this.files.set(`${base}/${name}.sig`, encode(JSON.parse(signFeed(key, bytes, {name, target, ...sign}))));
	}

	fetch = async (url: string | URL | Request): Promise<Response> => {
		const bytes = this.files.get(String(url));
		return bytes == null ? new Response('missing', {status: 404}) : new Response(Buffer.from(bytes));
	};
}

class FakeManager implements VelopackManagerLike {
	info: UpdateInfo | null = INFO;
	pending: VelopackAsset | null = null;
	applied: Array<VelopackAsset> = [];
	download: (info: UpdateInfo, progress?: (percent: number) => void) => Promise<void> = async () => {};

	async checkForUpdatesAsync(): Promise<UpdateInfo | null> {
		return this.info;
	}
	downloadUpdateAsync(info: UpdateInfo, progress?: (percent: number) => void): Promise<void> {
		return this.download(info, progress);
	}
	getUpdatePendingRestart(): VelopackAsset | null {
		return this.pending;
	}
	waitExitThenApplyUpdate(update: UpdateInfo | VelopackAsset): void {
		this.applied.push(update as VelopackAsset);
	}
}

let work: string;

beforeEach(() => {
	work = mkdtempSync(path.join(os.tmpdir(), 'shell-updater-'));
});

afterEach(() => {
	rmSync(work, {recursive: true, force: true});
});

function velopack(options: {manager?: FakeManager; server?: FeedServer; store?: UpdateStateFile} = {}) {
	const packagesDir = path.join(work, 'packages');
	mkdirSync(packagesDir, {recursive: true});
	const manager = options.manager ?? new FakeManager();
	const server = options.server ?? new FeedServer();
	if (options.server == null) server.put('win32/x64', 'releases.win.json', RELEASES, {build: NEW});
	const store = options.store ?? new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger);
	const feed = new SignedFeed({
		channel: 'stable',
		target: 'win32/x64',
		store,
		keys,
		fetch: server.fetch,
		userAgent: 'tetatet/test',
	});
	let quits = 0;
	const backend = new VelopackBackend({
		feed,
		store,
		checker: manager,
		downloader: manager,
		packagesDir,
		quit: () => {
			quits += 1;
		},
		logger,
		activityPollMs: 10,
	});
	return {backend, manager, server, store, packagesDir, quits: () => quits};
}

async function offerFrom(backend: VelopackBackend | AppImageBackend): Promise<UpdateOffer> {
	const check = await backend.check();
	if (check.kind !== 'offer') throw new Error(`expected an offer, got ${JSON.stringify(check)}`);
	return check.offer;
}

describe('UpdateStateFile', () => {
	it('keeps the replay store, the decline and the failures across a reload', () => {
		const file = path.join(work, 'tetatet-update.json');
		const first = new UpdateStateFile(file, logger);
		first.setFeed('latest', {ts: 1762344000, build: NEW});
		first.setDecline({prompt: 'download', at: 42});
		first.setFailures({version: NEW, count: 1});
		const second = new UpdateStateFile(file, logger);
		expect(second.getFeed('latest')).toEqual({ts: 1762344000, build: NEW});
		expect(second.getDecline()).toEqual({prompt: 'download', at: 42});
		expect(second.getFailures()).toEqual({version: NEW, count: 1});
	});

	it('starts empty on a missing or unknown file', () => {
		const file = path.join(work, 'tetatet-update.json');
		writeFileSync(file, JSON.stringify({v: 2, decline: {prompt: 'download', at: 1}}));
		expect(new UpdateStateFile(file, logger).getDecline()).toBeNull();
		expect(new UpdateStateFile(path.join(work, 'none.json'), logger).getStaged()).toBeNull();
	});
});

describe('SignedFeed', () => {
	it('rejects an older signed file after a relaunch', async () => {
		const file = path.join(work, 'tetatet-update.json');
		const server = new FeedServer();
		server.put('win32/x64', 'releases.win.json', RELEASES, {build: NEW, ts: 1762344000});
		const feed = (store: UpdateStateFile) =>
			new SignedFeed({channel: 'stable', target: 'win32/x64', store, keys, fetch: server.fetch, userAgent: 'x'});
		expect((await feed(new UpdateStateFile(file, logger)).read('releases.win.json')).kind).toBe('ok');
		server.put('win32/x64', 'releases.win.json', RELEASES, {build: NEW, ts: 1762343000});
		const replay = await feed(new UpdateStateFile(file, logger)).read('releases.win.json');
		expect(replay.kind).toBe('rejected');
	});

	it('reports a missing file as missing and a missing signature as rejected', async () => {
		const server = new FeedServer();
		const store = new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger);
		const feed = new SignedFeed({
			channel: 'stable',
			target: 'win32/x64',
			store,
			keys,
			fetch: server.fetch,
			userAgent: 'x',
		});
		expect((await feed.read('releases.win.json')).kind).toBe('missing');
		server.files.set(`${feed.baseUrl}/releases.win.json`, encode(RELEASES));
		expect(await feed.read('releases.win.json')).toEqual({
			kind: 'rejected',
			detail: 'releases.win.json.sig is missing',
		});
	});
});

describe('VelopackBackend', () => {
	it('offers the delta size when Velopack agrees with the signed feed', async () => {
		const {backend} = velopack();
		expect(await offerFrom(backend)).toEqual({version: NEW, label: NEW, downloadBytes: DELTA.byteLength});
	});

	it('rejects an UpdateInfo that differs from the signed releases.win.json', async () => {
		const manager = new FakeManager();
		manager.info = {...INFO, DeltasToTarget: [{...DELTA_ASSET, SHA256: 'f'.repeat(64)}]};
		const {backend} = velopack({manager});
		const check = await backend.check();
		expect(check.kind).toBe('rejected');
	});

	it('stages a rebuilt package that matches the signed sha256 and restores it at the next launch', async () => {
		const first = velopack();
		first.manager.download = async () => {
			writeFileSync(path.join(first.packagesDir, FULL_ASSET.FileName), PACKAGE);
		};
		const offer = await offerFrom(first.backend);
		await first.backend.download(offer, () => {});
		expect(first.store.getStaged()).toMatchObject({kind: 'velopack', version: NEW, sha256: sha256(PACKAGE)});

		const manager = new FakeManager();
		manager.pending = FULL_ASSET;
		const second = velopack({manager, store: new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger)});
		expect(await second.backend.restoreStaged()).toEqual({version: NEW, label: NEW, downloadBytes: 0});
		second.backend.apply({version: NEW, label: NEW, downloadBytes: 0});
		expect(manager.applied).toEqual([FULL_ASSET]);
		expect(second.quits()).toBe(1);
	});

	it('drops a staged record whose package no longer hashes to the recorded sha256', async () => {
		const first = velopack();
		first.manager.download = async () => {
			writeFileSync(path.join(first.packagesDir, FULL_ASSET.FileName), PACKAGE);
		};
		await first.backend.download(await offerFrom(first.backend), () => {});
		appendFileSync(path.join(first.packagesDir, FULL_ASSET.FileName), 'tampered');

		const manager = new FakeManager();
		manager.pending = FULL_ASSET;
		const store = new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger);
		const second = velopack({manager, store});
		expect(await second.backend.restoreStaged()).toBeNull();
		expect(new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger).getStaged()).toBeNull();
	});

	it('deletes a rebuilt package that does not match the signed sha256', async () => {
		const {backend, manager, packagesDir, store} = velopack();
		manager.download = async () => {
			writeFileSync(path.join(packagesDir, FULL_ASSET.FileName), 'not the signed package');
		};
		const offer = await offerFrom(backend);
		await expect(backend.download(offer, () => {})).rejects.toBeInstanceOf(UpdateHashMismatchError);
		expect(existsSync(path.join(packagesDir, FULL_ASSET.FileName))).toBe(false);
		expect(store.getStaged()).toBeNull();
	});

	it("treats Velopack's own checksum error as a bad hash and removes the partial files", async () => {
		const {backend, manager, packagesDir} = velopack();
		const partial = path.join(packagesDir, `tetatet_desktop-${NEW}-delta.partial`);
		manager.download = async () => {
			writeFileSync(partial, 'half a delta');
			throw new Error(`Checksum did not match for ${partial} (expected AB, actual CD)`);
		};
		const offer = await offerFrom(backend);
		await expect(backend.download(offer, () => {})).rejects.toBeInstanceOf(UpdateHashMismatchError);
		expect(readdirSync(packagesDir)).toEqual([]);
	});

	it('keeps other download errors as they are', async () => {
		const {backend, manager} = velopack();
		manager.download = async () => {
			throw new Error('IO error: connection reset');
		};
		const offer = await offerFrom(backend);
		const error = await backend.download(offer, () => {}).catch((caught: unknown) => caught);
		expect(error).not.toBeInstanceOf(UpdateHashMismatchError);
	});

	it('reports bytes growing in packages/ between 5% steps as progress', async () => {
		const {backend, manager, packagesDir} = velopack();
		const partial = path.join(packagesDir, `tetatet_desktop-${NEW}-full.partial`);
		manager.download = async (_info, progress) => {
			progress?.(5);
			for (let i = 0; i < 5; i += 1) {
				appendFileSync(partial, 'x'.repeat(1000));
				await new Promise((resolve) => setTimeout(resolve, 40));
			}
			rmSync(partial);
			writeFileSync(path.join(packagesDir, FULL_ASSET.FileName), PACKAGE);
		};
		const seen: Array<number> = [];
		await backend.download(await offerFrom(backend), (percent) => seen.push(percent));
		expect(seen[0]).toBe(5);
		expect(seen.length).toBeGreaterThanOrEqual(4);
		expect(new Set(seen)).toEqual(new Set([5]));
	});
});

describe('AppImageBackend', () => {
	const APPIMAGE = Buffer.from('#!/bin/sh\necho new AppImage\n');
	const URL = `${FEED_ORIGIN}/desktop/stable/linux/x64/v1.2.0/tetatet-1.2.0-linux-x64.AppImage`;

	function appImage(file: {sha256?: string; size?: number} = {}, store?: UpdateStateFile) {
		const directory = path.join(work, 'Applications');
		mkdirSync(directory, {recursive: true});
		const installedPath = path.join(directory, 'tetatet.AppImage');
		writeFileSync(installedPath, 'old');
		const server = new FeedServer();
		server.put(
			'linux/x64',
			'latest',
			{
				version: NEW,
				release: 'v1.2.0',
				files: {
					appimage: {
						name: 'tetatet-1.2.0-linux-x64.AppImage',
						url: URL,
						sha256: file.sha256 ?? sha256(APPIMAGE),
						size: file.size ?? APPIMAGE.byteLength,
					},
				},
			},
			{build: NEW},
		);
		const state = store ?? new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger);
		const target = {installedPath, directory};
		const backend = new AppImageBackend({
			feed: new SignedFeed({
				channel: 'stable',
				target: 'linux/x64',
				store: state,
				keys,
				fetch: server.fetch,
				userAgent: 'x',
			}),
			store: state,
			target,
			appVersion: () => OLD,
			fetch: (async (input: string | URL | Request) =>
				String(input) === URL
					? new Response(APPIMAGE, {headers: {'content-length': String(APPIMAGE.byteLength)}})
					: new Response('missing', {status: 404})) as typeof fetch,
			relaunch: () => {},
			quit: () => {},
			logger,
		});
		return {backend, store: state, directory};
	}

	it('stages an AppImage that matches the signed sha256 and size, and restores it', async () => {
		const first = appImage();
		await first.backend.download(await offerFrom(first.backend), () => {});
		expect(first.store.getStaged()).toMatchObject({kind: 'appimage', version: NEW, sha256: sha256(APPIMAGE)});
		const second = appImage({}, new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger));
		expect(await second.backend.restoreStaged()).toEqual({version: NEW, label: 'v1.2.0', downloadBytes: 0});
	});

	it('rejects an AppImage with the wrong sha256 and leaves no staging folder', async () => {
		const {backend, directory} = appImage({sha256: 'e'.repeat(64)});
		const offer = await offerFrom(backend);
		await expect(backend.download(offer, () => {})).rejects.toBeInstanceOf(UpdateHashMismatchError);
		expect(readdirSync(directory)).toEqual(['tetatet.AppImage']);
	});

	it('rejects an AppImage that is not the signed size', async () => {
		const {backend, directory} = appImage({size: APPIMAGE.byteLength + 1});
		const offer = await offerFrom(backend);
		await expect(backend.download(offer, () => {})).rejects.toBeInstanceOf(UpdateHashMismatchError);
		expect(readdirSync(directory)).toEqual(['tetatet.AppImage']);
	});

	it('drops a staged AppImage that changed since it was verified', async () => {
		const first = appImage();
		await first.backend.download(await offerFrom(first.backend), () => {});
		const staged = first.store.getStaged();
		if (staged?.kind !== 'appimage') throw new Error('nothing staged');
		appendFileSync(staged.stagedPath, 'tampered');
		const second = appImage({}, new UpdateStateFile(path.join(work, 'tetatet-update.json'), logger));
		expect(await second.backend.restoreStaged()).toBeNull();
		expect(second.store.getStaged()).toBeNull();
		expect(readdirSync(second.directory)).toEqual(['tetatet.AppImage']);
	});
});
