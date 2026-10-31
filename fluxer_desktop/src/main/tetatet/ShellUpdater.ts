// SPDX-License-Identifier: AGPL-3.0-or-later

// The update state machine from tetatet/docs/updater.md section 4.4. It asks before downloading and before
// installing, downloads in the background, and owns the check schedule. Everything platform specific
// (feed, Velopack, AppImage, dialogs, timers) comes in through ShellUpdaterDeps, so this file has no
// Electron imports and the tests drive it with fakes. ShellUpdaterRuntime.ts wires the real ones.

import {compareBuildVersions} from '@electron/main/tetatet/FeedVerifier';

export interface UpdateOffer {
	readonly version: string;
	readonly label: string;
	readonly downloadBytes: number;
}

export type BackendCheck =
	| {readonly kind: 'none'}
	| {readonly kind: 'rejected'; readonly detail: string}
	| {readonly kind: 'offer'; readonly offer: UpdateOffer};

export class UpdateHashMismatchError extends Error {
	// What the next attempt will download, when it differs from the failed offer (a delta rebuild that
	// failed is retried as the full package, so the prompt must show the full size).
	public readonly retryOffer: UpdateOffer | null;

	public constructor(message: string, retryOffer: UpdateOffer | null = null) {
		super(message);
		this.name = 'UpdateHashMismatchError';
		this.retryOffer = retryOffer;
	}
}

// Staging cannot work here (for example an AppImage in a folder the user cannot write), so the user is
// sent to the download page instead.
export class ManualInstallRequiredError extends Error {
	public constructor(message: string) {
		super(message);
		this.name = 'ManualInstallRequiredError';
	}
}

export interface UpdateBackend {
	// Reads and verifies the feed. Throws on network errors. Never downloads a package.
	check(): Promise<BackendCheck>;
	// Downloads and verifies the offer from the last check. Throws UpdateHashMismatchError on a bad hash.
	// Calls onProgress whenever bytes move, repeating the last percent if it has not changed: each call
	// re-arms the stall timer.
	download(offer: UpdateOffer, onProgress: (percent: number) => void): Promise<void>;
	// A package staged by an earlier launch that still verifies, or null.
	restoreStaged(): Promise<UpdateOffer | null>;
	discardStaged(): void;
	// Hands over to the installer and quits the app.
	apply(offer: UpdateOffer): void;
}

export interface UpdatePrompts {
	askDownload(offer: UpdateOffer): Promise<boolean>;
	askInstall(offer: UpdateOffer): Promise<boolean>;
	// A prompt is waiting for the window to show; open its dialog now.
	bringForward(): void;
	notifyDiscarded(): void;
	offerDownloadPage(offer: UpdateOffer): void;
	progress(percent: number | null): void;
}

export interface PromptDecline {
	readonly prompt: 'download' | 'install';
	readonly at: number;
}

export interface FailureCount {
	readonly version: string;
	readonly count: number;
}

export interface UpdateMemory {
	getDecline(): PromptDecline | null;
	setDecline(decline: PromptDecline | null): void;
	getFailures(): FailureCount | null;
	setFailures(failures: FailureCount | null): void;
}

export interface UpdateGate {
	publish(check: {readonly shellNewer: boolean; readonly modulesChanged: boolean}): void;
	// Runs controller.start() inside the gate, so the renderer sees the update as running.
	start(): boolean;
}

export interface UpdateClock {
	now(): number;
	setTimeout(callback: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
	random(): number;
}

export interface UpdateLogger {
	info(...args: Array<unknown>): void;
	warn(...args: Array<unknown>): void;
	error(...args: Array<unknown>): void;
}

export interface ShellUpdaterTiming {
	readonly intervalMs: number;
	readonly snoozeMs: number;
	readonly stallMs: number;
	readonly rejectRetryMs: number;
	readonly backoffMs: ReadonlyArray<number>;
}

export const DEFAULT_TIMING: ShellUpdaterTiming = Object.freeze({
	intervalMs: 4 * 60 * 60_000,
	snoozeMs: 24 * 60 * 60_000,
	stallMs: 120_000,
	rejectRetryMs: 60_000,
	backoffMs: Object.freeze([15 * 60_000, 30 * 60_000, 60 * 60_000, 120 * 60_000, 240 * 60_000]),
});

const MAX_FAILURES_PER_VERSION = 2;
const JITTER = 0.1;
const TEST_INTERVAL_MIN_SECONDS = 30;

// TETATET_UPDATE_INTERVAL_SECONDS, honoured only on the test channel. It also caps the 24 h snooze, the
// network backoff and the bad-signature retry at the same interval, so W4 can watch a declined prompt come
// back and an offline start recover without waiting 15 min.
export function resolveTestTiming(channel: string, intervalSeconds: string | undefined): Partial<ShellUpdaterTiming> {
	if (channel !== 'test') return {};
	const seconds = Number.parseInt(intervalSeconds ?? '', 10);
	if (!Number.isSafeInteger(seconds) || seconds <= 0) return {};
	const ms = Math.max(seconds, TEST_INTERVAL_MIN_SECONDS) * 1000;
	return {
		intervalMs: ms,
		snoozeMs: ms,
		rejectRetryMs: Math.min(DEFAULT_TIMING.rejectRetryMs, ms),
		backoffMs: DEFAULT_TIMING.backoffMs.map((backoff) => Math.min(backoff, ms)),
	};
}

// Decimal MB, as in the design's "9,8 MB".
export function formatDownloadSize(bytes: number, portuguese: boolean): string {
	const megabytes = bytes / 1_000_000;
	const digits = megabytes < 100 ? 1 : 0;
	const number = new Intl.NumberFormat(portuguese ? 'pt-BR' : 'en-US', {
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	}).format(megabytes);
	return `${number} MB`;
}

export interface ShellUpdaterDeps {
	readonly backend: UpdateBackend;
	readonly prompts: UpdatePrompts;
	readonly memory: UpdateMemory;
	readonly gate: UpdateGate;
	readonly clock: UpdateClock;
	readonly logger: UpdateLogger;
	readonly timing?: Partial<ShellUpdaterTiming>;
}

type Phase =
	| {readonly name: 'idle'}
	| {readonly name: 'available'; readonly offer: UpdateOffer}
	| {readonly name: 'downloading'; readonly offer: UpdateOffer; readonly done: Promise<void>}
	| {readonly name: 'ready'; readonly offer: UpdateOffer}
	| {readonly name: 'applying'; readonly offer: UpdateOffer};

export type ShellUpdaterPhase = Phase['name'];

interface InflightDownload {
	readonly version: string;
	readonly attempt: Promise<void>;
}

export class ShellUpdater {
	private readonly deps: ShellUpdaterDeps;
	private readonly timing: ShellUpdaterTiming;
	private phase: Phase = {name: 'idle'};
	private consent: string | null = null;
	private promptOpen = false;
	private checking: Promise<void> | null = null;
	private inflight: InflightDownload | null = null;
	private onDownloadProgress: ((percent: number) => void) | null = null;
	private timer: unknown = null;
	private networkFailures = 0;
	private lastCheckRejected = false;
	private rejectRetried = false;
	private lastCheckAt: number | null = null;
	private stopped = false;
	// tick() calls running now; a check inside one leaves the scheduling to it.
	private ticking = 0;

	public constructor(deps: ShellUpdaterDeps) {
		this.deps = deps;
		this.timing = {...DEFAULT_TIMING, ...deps.timing};
	}

	public get state(): ShellUpdaterPhase {
		return this.phase.name;
	}

	public get offer(): UpdateOffer | null {
		return this.phase.name === 'idle' ? null : this.phase.offer;
	}

	public async init(): Promise<void> {
		let staged: UpdateOffer | null = null;
		try {
			staged = await this.deps.backend.restoreStaged();
		} catch (error) {
			this.deps.logger.warn('Could not restore the staged update', error);
		}
		if (staged != null) {
			this.deps.logger.info('An update downloaded by an earlier launch is ready', {version: staged.version});
			this.setPhase({name: 'ready', offer: staged});
		}
	}

	public scheduleFirstCheck(delayMs: number): void {
		this.schedule(delayMs);
	}

	public stop(): void {
		this.stopped = true;
		if (this.timer != null) this.deps.clock.clearTimeout(this.timer);
		this.timer = null;
	}

	// The gate's check. Reads the feed; never prompts and never downloads.
	public async check(manual: boolean): Promise<{shellNewer: boolean; modulesChanged: boolean}> {
		if (this.phase.name === 'downloading' || this.phase.name === 'applying') {
			return this.gateCheck();
		}
		if (this.checking == null) {
			const run = this.runCheck(manual);
			this.checking = run;
			try {
				await run;
			} finally {
				if (this.checking === run) this.checking = null;
			}
		} else {
			await this.checking;
		}
		return this.gateCheck();
	}

	// The gate's start: the tray "Update now", the renderer's update icon and "Check for updates".
	public async start(): Promise<void> {
		const phase = this.phase;
		switch (phase.name) {
			case 'available':
				if (this.consent === phase.offer.version) {
					await this.download(phase.offer);
					return;
				}
				void this.promptDownload(true);
				return;
			case 'downloading':
				await phase.done;
				return;
			case 'ready':
				void this.promptInstall(true);
				return;
			default:
				return;
		}
	}

	public async tick(): Promise<void> {
		if (this.stopped) return;
		if (this.timer != null) this.deps.clock.clearTimeout(this.timer);
		this.timer = null;
		this.ticking += 1;
		try {
			await this.check(false);
		} catch {
		} finally {
			this.ticking -= 1;
		}
		if (this.stopped) return;
		// A bad signature is retried once after a minute (publish may have uploaded the file but not yet its
		// .sig), then waits for the next regular tick.
		const retryReject = this.lastCheckRejected && !this.rejectRetried;
		this.rejectRetried = retryReject;
		if (retryReject) {
			this.schedule(this.timing.rejectRetryMs);
		} else if (this.networkFailures > 0) {
			const index = Math.min(this.networkFailures, this.timing.backoffMs.length) - 1;
			this.schedule(this.timing.backoffMs[Math.max(0, index)]);
		} else {
			this.schedule(this.jittered(this.timing.intervalMs));
		}
		this.promptIfDue();
	}

	public resumed(): void {
		if (this.lastCheckAt == null || this.deps.clock.now() - this.lastCheckAt >= this.timing.intervalMs) {
			void this.tick();
		}
	}

	public networkReturned(): void {
		if (this.networkFailures > 0) {
			void this.tick();
		}
	}

	public get failingNetwork(): boolean {
		return this.networkFailures > 0;
	}

	private gateCheck(): {shellNewer: boolean; modulesChanged: boolean} {
		const name = this.phase.name;
		return {shellNewer: name === 'available' || name === 'ready' || name === 'downloading', modulesChanged: false};
	}

	private setPhase(phase: Phase): void {
		this.phase = phase;
		this.deps.gate.publish(this.gateCheck());
	}

	private schedule(delayMs: number): void {
		if (this.stopped) return;
		if (this.timer != null) this.deps.clock.clearTimeout(this.timer);
		this.timer = this.deps.clock.setTimeout(() => {
			this.timer = null;
			void this.tick();
		}, delayMs);
	}

	private jittered(ms: number): number {
		return Math.round(ms * (1 - JITTER + 2 * JITTER * this.deps.clock.random()));
	}

	private failuresFor(version: string): number {
		const failures = this.deps.memory.getFailures();
		return failures != null && failures.version === version ? failures.count : 0;
	}

	private recordFailure(version: string): void {
		this.deps.memory.setFailures({version, count: this.failuresFor(version) + 1});
	}

	private async runCheck(manual: boolean): Promise<void> {
		let result: BackendCheck;
		try {
			result = await this.deps.backend.check();
		} catch (error) {
			this.networkFailures += 1;
			this.deps.logger.warn('The update check failed', {failures: this.networkFailures, error});
			if (manual) throw error;
			return;
		} finally {
			this.lastCheckAt = this.deps.clock.now();
		}
		const recovered = this.networkFailures > 0;
		this.networkFailures = 0;
		// A gate check that works after network failures would otherwise leave the next tick on the backoff
		// timer, up to 15 min, so the update icon shows the update but prompt 1 waits. Run a tick now: it
		// checks the feed again and does the scheduling and the prompt by its usual rules. The timer fires
		// after this check returns, so the gate publishes its result first.
		if (recovered && this.ticking === 0) {
			this.deps.logger.info('The update check works again, running a tick');
			this.schedule(0);
		}
		this.lastCheckRejected = result.kind === 'rejected';
		if (result.kind === 'rejected') {
			this.deps.logger.warn('The update feed failed verification, treating it as no update', {detail: result.detail});
			return;
		}
		if (result.kind === 'none') {
			if (this.phase.name === 'available') this.setPhase({name: 'idle'});
			return;
		}
		const offer = result.offer;
		if (this.failuresFor(offer.version) >= MAX_FAILURES_PER_VERSION) {
			this.deps.logger.info('Not offering an update that already failed twice', {version: offer.version});
			if (this.phase.name === 'available') this.setPhase({name: 'idle'});
			return;
		}
		const current = this.phase;
		if (current.name === 'ready') {
			if (compareBuildVersions(offer.version, current.offer.version) <= 0) return;
			this.deps.logger.info('A newer update replaces the staged one', {
				staged: current.offer.version,
				version: offer.version,
			});
			this.deps.backend.discardStaged();
		}
		if (current.name === 'applying' || current.name === 'downloading') return;
		this.setPhase({name: 'available', offer});
	}

	private snoozed(prompt: PromptDecline['prompt']): boolean {
		const decline = this.deps.memory.getDecline();
		return decline != null && decline.prompt === prompt && this.deps.clock.now() - decline.at < this.timing.snoozeMs;
	}

	private promptIfDue(): void {
		const phase = this.phase;
		if (phase.name === 'available' && !this.snoozed('download')) {
			void this.promptDownload(false);
		} else if (phase.name === 'ready' && !this.snoozed('install')) {
			void this.promptInstall(false);
		}
	}

	private async promptDownload(manual: boolean): Promise<void> {
		if (this.promptOpen) {
			if (manual) this.deps.prompts.bringForward();
			return;
		}
		const phase = this.phase;
		if (phase.name !== 'available') return;
		this.promptOpen = true;
		let accepted: boolean;
		try {
			accepted = await this.deps.prompts.askDownload(phase.offer);
		} catch (error) {
			this.deps.logger.error('The download prompt failed', error);
			return;
		} finally {
			this.promptOpen = false;
		}
		const now = this.phase;
		if (now.name !== 'available' || now.offer.version !== phase.offer.version) return;
		if (!accepted) {
			this.deps.logger.info('The user declined the download', {version: phase.offer.version});
			this.deps.memory.setDecline({prompt: 'download', at: this.deps.clock.now()});
			return;
		}
		this.deps.memory.setDecline(null);
		this.consent = phase.offer.version;
		if (!this.deps.gate.start()) {
			await this.download(phase.offer);
		}
	}

	private download(offer: UpdateOffer): Promise<void> {
		const done = this.runDownload(offer);
		this.setPhase({name: 'downloading', offer, done});
		return done;
	}

	private async runDownload(offer: UpdateOffer): Promise<void> {
		this.consent = null;
		let stallTimer: unknown = null;
		let resolveStall: (() => void) | null = null;
		const stalled = new Promise<'stalled'>((resolve) => {
			resolveStall = () => resolve('stalled');
		});
		const armStall = (): void => {
			if (stallTimer != null) this.deps.clock.clearTimeout(stallTimer);
			stallTimer = this.deps.clock.setTimeout(() => resolveStall?.(), this.timing.stallMs);
		};
		this.onDownloadProgress = (percent) => {
			this.deps.prompts.progress(percent);
			armStall();
		};
		armStall();
		this.deps.prompts.progress(0);
		let inflight = this.inflight;
		if (inflight == null || inflight.version !== offer.version) {
			// Velopack has no cancel, so a stalled attempt keeps running; a later "Baixar" for the same
			// version joins it instead of starting a second download.
			const attempt = this.deps.backend.download(offer, (percent) => this.onDownloadProgress?.(percent));
			const started: InflightDownload = {version: offer.version, attempt};
			inflight = started;
			this.inflight = started;
			attempt.then(
				() => this.downloadFinished(offer),
				() => {},
			);
			attempt
				.finally(() => {
					if (this.inflight === started) this.inflight = null;
				})
				.catch(() => {});
		}
		let outcome: 'done' | 'stalled';
		try {
			outcome = await Promise.race([inflight.attempt.then(() => 'done' as const), stalled]);
		} catch (error) {
			this.downloadFailed(offer, error);
			return;
		} finally {
			if (stallTimer != null) this.deps.clock.clearTimeout(stallTimer);
			resolveStall = null;
			this.onDownloadProgress = null;
		}
		if (outcome === 'stalled') {
			this.downloadFailed(offer, new Error(`no download progress for ${this.timing.stallMs} ms`));
		}
	}

	private downloadFinished(offer: UpdateOffer): void {
		const phase = this.phase;
		if (phase.name === 'ready' || phase.name === 'applying') return;
		// A download that stalled and then finished still counts, unless a newer build replaced it.
		if (phase.name !== 'idle' && phase.offer.version !== offer.version) return;
		this.deps.logger.info('The update is downloaded and verified', {version: offer.version});
		this.deps.prompts.progress(null);
		this.deps.memory.setFailures(null);
		this.setPhase({name: 'ready', offer});
		void this.promptInstall(false);
	}

	private downloadFailed(offer: UpdateOffer, error: unknown): void {
		this.deps.prompts.progress(null);
		const phase = this.phase;
		if (phase.name !== 'downloading' || phase.offer.version !== offer.version) return;
		this.recordFailure(offer.version);
		if (error instanceof ManualInstallRequiredError) {
			this.deps.logger.warn('The update cannot be staged here, pointing at the download page', error);
			this.deps.memory.setFailures({version: offer.version, count: MAX_FAILURES_PER_VERSION});
			this.setPhase({name: 'idle'});
			this.deps.prompts.offerDownloadPage(offer);
			return;
		}
		let retry = offer;
		if (error instanceof UpdateHashMismatchError) {
			this.deps.logger.error('The downloaded update failed verification and was discarded', error);
			this.deps.prompts.notifyDiscarded();
			if (error.retryOffer?.version === offer.version) retry = error.retryOffer;
		} else {
			this.deps.logger.warn('The update download failed', {version: offer.version, error});
		}
		this.setPhase({name: 'available', offer: retry});
	}

	private async promptInstall(manual: boolean): Promise<void> {
		if (this.promptOpen) {
			if (manual) this.deps.prompts.bringForward();
			return;
		}
		const phase = this.phase;
		if (phase.name !== 'ready') return;
		if (!manual && this.snoozed('install')) return;
		this.promptOpen = true;
		let accepted: boolean;
		try {
			accepted = await this.deps.prompts.askInstall(phase.offer);
		} catch (error) {
			this.deps.logger.error('The install prompt failed', error);
			return;
		} finally {
			this.promptOpen = false;
		}
		const now = this.phase;
		if (now.name !== 'ready' || now.offer.version !== phase.offer.version) return;
		if (!accepted) {
			this.deps.logger.info('The user put off the install', {version: phase.offer.version});
			this.deps.memory.setDecline({prompt: 'install', at: this.deps.clock.now()});
			return;
		}
		this.deps.memory.setDecline(null);
		this.setPhase({name: 'applying', offer: phase.offer});
		try {
			this.deps.backend.apply(phase.offer);
		} catch (error) {
			this.deps.logger.error('Applying the update failed', error);
			this.recordFailure(phase.offer.version);
			this.setPhase({name: 'ready', offer: phase.offer});
		}
	}
}
