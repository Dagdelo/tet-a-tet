// SPDX-License-Identifier: AGPL-3.0-or-later

// The feed reader, the Velopack and AppImage backends and the userData/tetatet-update.json store behind
// ShellUpdater (tetatet/docs/updater.md section 4.4). Nothing here imports Electron: ShellUpdaterRuntime.ts
// passes in net.fetch, the app version, the packages folder, the Velopack managers and app.quit, so the
// tests can run these with fakes and temp folders.

import {createHash} from 'node:crypto';
import {
	createReadStream,
	existsSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
	type AppImageTarget,
	applyStagedAppImageUpdate,
	type StagedAppImageUpdate,
	stageAppImageUpdate,
	sweepAbandonedAppImageUpdates,
} from '@electron/main/AppImageUpdate';
import {
	type AcceptedFeed,
	compareBuildVersions,
	crossCheckUpdateInfo,
	FEED_ORIGIN,
	type FeedChannel,
	type FeedName,
	type FeedTarget,
	type FeedVerification,
	type LatestFile,
	verifyFeedFile,
} from '@electron/main/tetatet/FeedVerifier';
import {InvalidNupkgError, nupkgContentDigest} from '@electron/main/tetatet/NupkgDigest';
import {
	type BackendCheck,
	type FailureCount,
	ManualInstallRequiredError,
	type PromptDecline,
	type UpdateBackend,
	UpdateHashMismatchError,
	type UpdateLogger,
	type UpdateMemory,
	type UpdateOffer,
} from '@electron/main/tetatet/ShellUpdater';
import type {UpdateInfo, UpdateManager, VelopackAsset} from 'velopack';

export const FEED_TIMEOUT_MS = 30_000;
const FEED_MAX_BYTES = 2_000_000;
// How often the Velopack backend looks at packages/ for bytes on disk while a download runs.
const ACTIVITY_POLL_MS = 5_000;

export async function hashFile(file: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(file, {highWaterMark: 1 << 20})) {
		hash.update(chunk as Buffer);
	}
	return hash.digest('hex');
}

export type StagedRecord =
	| {
			readonly kind: 'velopack';
			readonly version: string;
			readonly label: string;
			readonly fileName: string;
			readonly sha256: string;
	  }
	| {
			readonly kind: 'appimage';
			readonly version: string;
			readonly label: string;
			readonly stagedPath: string;
			readonly stagingDirectory: string;
			readonly sha256: string;
	  };

interface PersistedState {
	feeds: Record<string, AcceptedFeed>;
	decline: PromptDecline | null;
	failures: FailureCount | null;
	staged: StagedRecord | null;
	// The version whose delta rebuild failed our check; its next download skips the deltas.
	deltaRejected: string | null;
}

export class UpdateStateFile implements UpdateMemory {
	private readonly file: string;
	private readonly logger: UpdateLogger;
	private state: PersistedState;

	public constructor(file: string, logger: UpdateLogger) {
		this.file = file;
		this.logger = logger;
		this.state = UpdateStateFile.load(file);
	}

	private static load(file: string): PersistedState {
		const empty: PersistedState = {feeds: {}, decline: null, failures: null, staged: null, deltaRejected: null};
		try {
			const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedState> & {v?: unknown};
			if (parsed.v !== 1) return empty;
			return {
				feeds: parsed.feeds != null && typeof parsed.feeds === 'object' ? parsed.feeds : {},
				decline: parsed.decline ?? null,
				failures: parsed.failures ?? null,
				staged: parsed.staged ?? null,
				deltaRejected: typeof parsed.deltaRejected === 'string' ? parsed.deltaRejected : null,
			};
		} catch {
			return empty;
		}
	}

	private save(): void {
		const temporary = `${this.file}.tmp`;
		try {
			writeFileSync(temporary, `${JSON.stringify({v: 1, ...this.state}, null, '\t')}\n`);
			renameSync(temporary, this.file);
		} catch (error) {
			this.logger.warn('Failed to save the update state', error);
		}
	}

	getFeed(name: FeedName): AcceptedFeed | null {
		const value = this.state.feeds[name];
		return value != null && typeof value.ts === 'number' && typeof value.build === 'string' ? value : null;
	}
	setFeed(name: FeedName, accepted: AcceptedFeed): void {
		this.state.feeds[name] = accepted;
		this.save();
	}
	getDecline(): PromptDecline | null {
		return this.state.decline;
	}
	setDecline(decline: PromptDecline | null): void {
		this.state.decline = decline;
		this.save();
	}
	getFailures(): FailureCount | null {
		return this.state.failures;
	}
	setFailures(failures: FailureCount | null): void {
		this.state.failures = failures;
		this.save();
	}
	getStaged(): StagedRecord | null {
		return this.state.staged;
	}
	setStaged(staged: StagedRecord | null): void {
		this.state.staged = staged;
		this.save();
	}
	getDeltaRejected(): string | null {
		return this.state.deltaRejected;
	}
	setDeltaRejected(version: string | null): void {
		if (this.state.deltaRejected === version) return;
		this.state.deltaRejected = version;
		this.save();
	}
}

export class FeedNetworkError extends Error {
	public constructor(message: string) {
		super(message);
		this.name = 'FeedNetworkError';
	}
}

export type FetchedFeed<N extends FeedName> =
	| {readonly kind: 'missing'}
	| {readonly kind: 'rejected'; readonly detail: string}
	| {readonly kind: 'ok'; readonly result: Extract<FeedVerification<N>, {ok: true}>};

export type FeedFetch = (
	url: string,
	init: {readonly signal: AbortSignal; readonly headers: Record<string, string>},
) => Promise<Response>;

export interface SignedFeedOptions {
	readonly channel: FeedChannel;
	readonly target: FeedTarget;
	readonly store: UpdateStateFile;
	readonly keys: Readonly<Record<string, string>>;
	readonly fetch: FeedFetch;
	readonly userAgent: string;
}

export class SignedFeed {
	private readonly base: string;
	private readonly options: SignedFeedOptions;

	public constructor(options: SignedFeedOptions) {
		this.base = `${FEED_ORIGIN}/desktop/${options.channel}/${options.target}`;
		this.options = options;
	}

	public get baseUrl(): string {
		return this.base;
	}

	private async fetchBytes(name: string): Promise<Uint8Array | null> {
		let response: Response;
		try {
			response = await this.options.fetch(`${this.base}/${name}`, {
				signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
				headers: {Accept: 'application/json', 'Cache-Control': 'no-cache', 'User-Agent': this.options.userAgent},
			});
		} catch (error) {
			throw new FeedNetworkError(`${name}: ${String(error)}`);
		}
		if (response.status === 404) return null;
		if (!response.ok) throw new FeedNetworkError(`${name}: HTTP ${response.status}`);
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (bytes.byteLength > FEED_MAX_BYTES) throw new FeedNetworkError(`${name}: ${bytes.byteLength} bytes is too big`);
		return bytes;
	}

	public async read<N extends FeedName>(name: N): Promise<FetchedFeed<N>> {
		const bytes = await this.fetchBytes(name);
		if (bytes == null) return {kind: 'missing'};
		const signature = await this.fetchBytes(`${name}.sig`);
		if (signature == null) return {kind: 'rejected', detail: `${name}.sig is missing`};
		const {store} = this.options;
		const result = verifyFeedFile({
			name,
			bytes,
			signature: Buffer.from(signature).toString('utf8'),
			channel: this.options.channel,
			target: this.options.target,
			keys: this.options.keys,
			lastAccepted: store.getFeed(name),
		});
		if (!result.ok) return {kind: 'rejected', detail: `${result.reason}: ${result.detail}`};
		store.setFeed(name, result.accepted);
		return {kind: 'ok', result};
	}
}

export type VelopackManagerLike = Pick<
	UpdateManager,
	'checkForUpdatesAsync' | 'downloadUpdateAsync' | 'getUpdatePendingRestart' | 'waitExitThenApplyUpdate'
>;

export interface VelopackBackendOptions {
	readonly feed: SignedFeed;
	readonly store: UpdateStateFile;
	// Reads releases.win.json with the 30 s feed timeout.
	readonly checker: VelopackManagerLike;
	// Downloads packages with no timeout: an HttpSource timeout covers the whole transfer, so a 30 s cap
	// would fail any full package on a link below about 94 Mbps. ShellUpdater's stall timer covers hangs.
	readonly downloader: VelopackManagerLike;
	// Velopack's root\packages, where it writes <name>.partial and keeps the full package.
	readonly packagesDir: string;
	readonly quit: () => void;
	readonly logger: UpdateLogger;
	readonly activityPollMs?: number;
}

function partialName(fileName: string): string {
	return fileName.replace(/\.nupkg$/i, '.partial');
}

function isVelopackChecksumError(error: unknown): boolean {
	return /checksum/i.test(error instanceof Error ? error.message : String(error));
}

// The same update with no deltas: Velopack then downloads the full package.
function withoutDeltas(info: UpdateInfo): UpdateInfo {
	return {...info, DeltasToTarget: []};
}

interface PendingUpdate {
	readonly info: UpdateInfo;
	// TetatetContentSha256 from the verified releases.win.json.
	readonly contentSha256: ReadonlyMap<string, string>;
}

export class VelopackBackend implements UpdateBackend {
	private readonly options: VelopackBackendOptions;
	private pending: PendingUpdate | null = null;
	private stagedAsset: VelopackAsset | null = null;

	public constructor(options: VelopackBackendOptions) {
		this.options = options;
	}

	private packagePath(fileName: string): string {
		return path.join(this.options.packagesDir, fileName);
	}

	private async releaseLabel(build: string): Promise<string> {
		try {
			const latest = await this.options.feed.read('latest');
			if (latest.kind === 'ok' && latest.result.document.version === build && latest.result.document.release) {
				return latest.result.document.release;
			}
		} catch (error) {
			this.options.logger.warn('Could not read latest for the release label', error);
		}
		return build;
	}

	public async check(): Promise<BackendCheck> {
		const releases = await this.options.feed.read('releases.win.json');
		if (releases.kind === 'missing') return {kind: 'none'};
		if (releases.kind === 'rejected') return releases;
		const info = await this.options.checker.checkForUpdatesAsync();
		if (info == null) return {kind: 'none'};
		const cross = crossCheckUpdateInfo(info, releases.result.document, releases.result.payload.build);
		if (!cross.ok) return {kind: 'rejected', detail: `Velopack update info: ${cross.detail}`};
		this.pending = {info, contentSha256: releases.result.document.contentSha256};
		const deltas = this.deltaRejected(info) ? [] : (info.DeltasToTarget ?? []);
		const downloadBytes =
			deltas.length > 0 ? deltas.reduce((sum, asset) => sum + asset.Size, 0) : info.TargetFullRelease.Size;
		const version = info.TargetFullRelease.Version;
		return {kind: 'offer', offer: {version, label: await this.releaseLabel(version), downloadBytes}};
	}

	// A delta rebuild of this version already failed our check, so it is fetched as a full package.
	private deltaRejected(info: UpdateInfo): boolean {
		return this.options.store.getDeltaRejected() === info.TargetFullRelease.Version;
	}

	// A signature of what is in packages/, names and sizes.
	private packagesSnapshot(): string {
		try {
			return readdirSync(this.options.packagesDir, {withFileTypes: true})
				.filter((entry) => entry.isFile())
				.map((entry) => `${entry.name}:${statSync(this.packagePath(entry.name)).size}`)
				.sort()
				.join('|');
		} catch {
			return '';
		}
	}

	// Velopack reports progress only in 5% steps, about 17.5 MB of a full package. So while it downloads,
	// any change on disk in packages/ also counts as progress, which keeps ShellUpdater's stall timer from
	// firing on a slow but working link (repeating the last percent).
	private watchActivity(onActivity: () => void): () => void {
		let last = this.packagesSnapshot();
		const timer = setInterval(() => {
			const now = this.packagesSnapshot();
			if (now !== last) {
				last = now;
				onActivity();
			}
		}, this.options.activityPollMs ?? ACTIVITY_POLL_MS);
		timer.unref?.();
		return () => clearInterval(timer);
	}

	private discardPartials(info: UpdateInfo): void {
		for (const asset of [info.TargetFullRelease, ...(info.DeltasToTarget ?? [])]) {
			rmSync(this.packagePath(partialName(asset.FileName)), {force: true});
		}
	}

	public async download(offer: UpdateOffer, onProgress: (percent: number) => void): Promise<void> {
		const pending = this.pending;
		if (pending == null || pending.info.TargetFullRelease.Version !== offer.version) {
			throw new Error(`no checked update for ${offer.version}`);
		}
		const info = this.deltaRejected(pending.info) ? withoutDeltas(pending.info) : pending.info;
		const deltas = info.DeltasToTarget?.length ?? 0;
		let percent = 0;
		const stopWatching = this.watchActivity(() => onProgress(percent));
		try {
			await this.options.downloader.downloadUpdateAsync(info, (value) => {
				percent = value;
				onProgress(value);
			});
		} catch (error) {
			if (isVelopackChecksumError(error)) {
				this.discardPartials(pending.info);
				this.discardPartials(withoutDeltas(pending.info));
				const message = error instanceof Error ? error.message : String(error);
				if (deltas > 0) this.rejectDelta(null, offer, info, message);
				throw new UpdateHashMismatchError(message);
			}
			throw error;
		} finally {
			stopWatching();
		}
		// Velopack checks each file it downloads but not the full package it rebuilds from deltas (S2).
		const target = info.TargetFullRelease;
		const file = this.packagePath(target.FileName);
		if (!existsSync(file)) {
			throw new Error(`the downloaded package is not at ${file}`);
		}
		const signed = target.SHA256.toLowerCase();
		// The staged record keeps the byte sha256 whichever check passes: restoreStaged re-hashes the file.
		let sha256: string;
		if (deltas === 0) {
			sha256 = await hashFile(file);
			if (sha256 !== signed) {
				rmSync(file, {force: true});
				throw new UpdateHashMismatchError(`${target.FileName} sha256 ${sha256}, signed ${target.SHA256}`);
			}
			this.options.logger.info('The package matches the signed file sha256', {file: target.FileName, deltas});
		} else {
			sha256 = await this.checkRebuilt(file, offer, info, pending.contentSha256);
		}
		this.options.store.setDeltaRejected(null);
		this.stagedAsset = target;
		this.options.store.setStaged({
			kind: 'velopack',
			version: target.Version,
			label: offer.label,
			fileName: target.FileName,
			sha256,
		});
	}

	// A package rebuilt from deltas has the full package's entries in a different zip container, so it is
	// checked by content digest (W3-3). If Velopack fell back to the full package on its own, the file sha256
	// matches and that is enough. Returns the file sha256. I/O errors are thrown as they are, so they count
	// as an ordinary failed download and the file stays.
	private async checkRebuilt(
		file: string,
		offer: UpdateOffer,
		info: UpdateInfo,
		contentSha256: ReadonlyMap<string, string>,
	): Promise<string> {
		const target = info.TargetFullRelease;
		const deltas = info.DeltasToTarget.length;
		const [sha256, content] = await Promise.all([
			hashFile(file),
			nupkgContentDigest(file).then(
				(digest) => ({digest, invalid: null}),
				(error: unknown) => {
					if (error instanceof InvalidNupkgError) return {digest: null, invalid: error.message};
					throw error;
				},
			),
		]);
		if (sha256 === target.SHA256.toLowerCase()) {
			this.options.logger.info('The package matches the signed file sha256', {file: target.FileName, deltas});
			return sha256;
		}
		const label = `${target.FileName} rebuilt from ${deltas} deltas`;
		const expected = contentSha256.get(target.FileName);
		if (expected == null)
			this.rejectDelta(file, offer, info, `${label}: the signed feed has no TetatetContentSha256 for it`);
		if (content.digest == null) this.rejectDelta(file, offer, info, `${label}: no content digest: ${content.invalid}`);
		if (content.digest !== expected) {
			this.rejectDelta(file, offer, info, `${label}: content digest ${content.digest}, signed ${expected}`);
		}
		this.options.logger.info('The rebuilt package matches the signed content digest', {file: target.FileName, deltas});
		return sha256;
	}

	// Deletes a failed delta rebuild and marks the version, so the retry downloads the full package. The error
	// carries the retry offer with the full size, for ShellUpdater to show before its next check.
	private rejectDelta(file: string | null, offer: UpdateOffer, info: UpdateInfo, detail: string): never {
		if (file != null) rmSync(file, {force: true});
		this.options.store.setDeltaRejected(info.TargetFullRelease.Version);
		throw new UpdateHashMismatchError(detail, {...offer, downloadBytes: info.TargetFullRelease.Size});
	}

	public async restoreStaged(): Promise<UpdateOffer | null> {
		const {store, logger} = this.options;
		const record = store.getStaged();
		if (record?.kind !== 'velopack') return null;
		let asset: VelopackAsset | null = null;
		try {
			asset = this.options.downloader.getUpdatePendingRestart();
		} catch (error) {
			logger.warn('Velopack could not report a pending update', error);
		}
		const file = this.packagePath(record.fileName);
		const matches =
			asset != null &&
			asset.Version === record.version &&
			asset.FileName === record.fileName &&
			existsSync(file) &&
			(await hashFile(file)) === record.sha256;
		if (!matches || asset == null) {
			logger.info('The staged update is gone or changed, forgetting it', {version: record.version});
			store.setStaged(null);
			return null;
		}
		this.stagedAsset = asset;
		return {version: record.version, label: record.label, downloadBytes: 0};
	}

	public discardStaged(): void {
		this.stagedAsset = null;
		this.options.store.setStaged(null);
	}

	public apply(offer: UpdateOffer): void {
		const asset = this.stagedAsset;
		if (asset == null || asset.Version !== offer.version) {
			throw new Error(`no staged package for ${offer.version}`);
		}
		this.options.store.setStaged(null);
		this.options.logger.info('Applying the update and restarting', {version: offer.version});
		this.options.downloader.waitExitThenApplyUpdate(asset, false, true);
		this.options.quit();
	}
}

const MANUAL_STAGING_CODES = new Set(['EACCES', 'EPERM', 'EROFS']);

export interface AppImageBackendOptions {
	readonly feed: SignedFeed;
	readonly store: UpdateStateFile;
	readonly target: AppImageTarget;
	readonly appVersion: () => string;
	// Fetches the AppImage; the runtime adds the User-Agent.
	readonly fetch: typeof fetch;
	readonly relaunch: () => void;
	readonly quit: () => void;
	readonly logger: UpdateLogger;
}

export class AppImageBackend implements UpdateBackend {
	private readonly options: AppImageBackendOptions;
	private pending: {readonly version: string; readonly file: LatestFile} | null = null;
	private staged: StagedAppImageUpdate | null = null;

	public constructor(options: AppImageBackendOptions) {
		this.options = options;
	}

	public async check(): Promise<BackendCheck> {
		const latest = await this.options.feed.read('latest');
		if (latest.kind === 'missing') return {kind: 'none'};
		if (latest.kind === 'rejected') return latest;
		const document = latest.result.document;
		if (compareBuildVersions(document.version, this.options.appVersion()) <= 0) return {kind: 'none'};
		const file = document.files.appimage;
		if (file == null) return {kind: 'rejected', detail: 'latest names no AppImage'};
		this.pending = {version: document.version, file};
		return {
			kind: 'offer',
			offer: {version: document.version, label: document.release ?? document.version, downloadBytes: file.size},
		};
	}

	public async download(offer: UpdateOffer, onProgress: (percent: number) => void): Promise<void> {
		const pending = this.pending;
		if (pending == null || pending.version !== offer.version) {
			throw new Error(`no checked update for ${offer.version}`);
		}
		const {file} = pending;
		let staged: StagedAppImageUpdate;
		try {
			staged = await stageAppImageUpdate({
				target: this.options.target,
				url: file.url,
				expectedSha256: file.sha256,
				fetchImpl: this.options.fetch,
				onProgress: ({transferred}) => onProgress(Math.min(100, (transferred / file.size) * 100)),
			});
		} catch (error) {
			const name = error instanceof Error ? error.name : '';
			const code = error != null && typeof error === 'object' ? (error as {code?: unknown}).code : undefined;
			if (name === 'AppImageChecksumError') throw new UpdateHashMismatchError(String(error));
			if (name === 'AppImageStagingError' && typeof code === 'string' && MANUAL_STAGING_CODES.has(code)) {
				throw new ManualInstallRequiredError(String(error));
			}
			throw error;
		}
		if (statSync(staged.stagedPath).size !== file.size) {
			rmSync(staged.stagingDirectory, {recursive: true, force: true});
			throw new UpdateHashMismatchError(`the AppImage is not the signed ${file.size} bytes`);
		}
		this.staged = staged;
		this.options.store.setStaged({
			kind: 'appimage',
			version: offer.version,
			label: offer.label,
			stagedPath: staged.stagedPath,
			stagingDirectory: staged.stagingDirectory,
			sha256: file.sha256,
		});
	}

	private sweep(): void {
		try {
			const reclaimed = sweepAbandonedAppImageUpdates(this.options.target);
			if (reclaimed.length > 0)
				this.options.logger.info('Reclaimed abandoned AppImage staging directories', {count: reclaimed.length});
		} catch (error) {
			this.options.logger.warn('Failed to reclaim abandoned AppImage staging directories', error);
		}
	}

	public async restoreStaged(): Promise<UpdateOffer | null> {
		const {store, logger, target} = this.options;
		const record = store.getStaged();
		if (record?.kind !== 'appimage') {
			this.sweep();
			return null;
		}
		let valid = false;
		try {
			valid =
				compareBuildVersions(record.version, this.options.appVersion()) > 0 &&
				path.dirname(record.stagingDirectory) === target.directory &&
				existsSync(record.stagedPath) &&
				(await hashFile(record.stagedPath)) === record.sha256;
		} catch (error) {
			logger.warn('Could not check the staged AppImage', error);
		}
		if (!valid) {
			logger.info('The staged AppImage is gone or changed, discarding it', {version: record.version});
			store.setStaged(null);
			this.sweep();
			return null;
		}
		this.staged = {stagedPath: record.stagedPath, stagingDirectory: record.stagingDirectory};
		return {version: record.version, label: record.label, downloadBytes: 0};
	}

	public discardStaged(): void {
		if (this.staged != null) {
			rmSync(this.staged.stagingDirectory, {recursive: true, force: true});
		}
		this.staged = null;
		this.options.store.setStaged(null);
	}

	public apply(offer: UpdateOffer): void {
		const staged = this.staged;
		if (staged == null) throw new Error(`no staged AppImage for ${offer.version}`);
		applyStagedAppImageUpdate(this.options.target, staged);
		this.options.store.setStaged(null);
		this.options.logger.info('Replaced the AppImage, restarting', {version: offer.version});
		this.options.relaunch();
		this.options.quit();
	}
}
