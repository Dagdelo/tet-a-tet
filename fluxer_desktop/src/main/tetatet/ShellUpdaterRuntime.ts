// SPDX-License-Identifier: AGPL-3.0-or-later

// Electron side of ShellUpdater: wires net.fetch, the Velopack managers and the AppImage target into the
// backends in ShellUpdaterBackends.ts, and owns the prompts and the gate. Bootstrap starts it after the
// main app loads when the module system is compiled out (tetatet/docs/updater.md section 4.4).

import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {createChildLogger} from '@electron/common/Logger';
import {armDesktopUpdate, publishDesktopUpdateCheck, startDesktopUpdate} from '@electron/main/DesktopUpdateGate';
import {shouldDisableModuleUpdatesForLaunch} from '@electron/main/LaunchOptions';
import {relaunchStableLaunchPath} from '@electron/main/LinuxLaunchPath';
import {onMainWindowReady} from '@electron/main/ModuleBootHandoff';
import {moduleNetworkFetch} from '@electron/main/ModuleNetworkFetch';
import {openExternalDeduped} from '@electron/main/OpenExternal';
import {resolveShellUpdatePlan, ShellUpdateCapability} from '@electron/main/ShellUpdateCapability';
import {FEED_PUBLIC_KEYS} from '@electron/main/tetatet/FeedKeys';
import type {FeedChannel, FeedTarget} from '@electron/main/tetatet/FeedVerifier';
import {
	DEFAULT_TIMING,
	formatDownloadSize,
	resolveTestTiming,
	ShellUpdater,
	type UpdateOffer,
	type UpdatePrompts,
} from '@electron/main/tetatet/ShellUpdater';
import {
	AppImageBackend,
	FEED_TIMEOUT_MS,
	SignedFeed,
	UpdateStateFile,
	VelopackBackend,
	type VelopackManagerLike,
} from '@electron/main/tetatet/ShellUpdaterBackends';
import {DOWNLOAD_PAGE_URL} from '@electron/main/UpdaterDownloads';
import {getMainWindow, showWindow} from '@electron/main/Window';
import {app, dialog, Notification, net, powerMonitor} from 'electron';

const logger = createChildLogger('ShellUpdater');
const requireModule = createRequire(import.meta.url);

const STATE_FILE_NAME = 'tetatet-update.json';
const FIRST_CHECK_DELAY_MS = 60_000;
const ONLINE_POLL_MS = 30_000;
const TEST_INTERVAL_ENV = 'TETATET_UPDATE_INTERVAL_SECONDS';

// Packaged package.json field set by electron-builder extraMetadata from TETATET_UPDATE_CHANNEL.
function readUpdateChannel(): FeedChannel {
	try {
		const manifest = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as {
			tetatetUpdateChannel?: unknown;
		};
		return manifest.tetatetUpdateChannel === 'test' ? 'test' : 'stable';
	} catch {
		return 'stable';
	}
}

function userAgent(): string {
	return `tetatet/${app.getVersion()} (${process.platform}; ${process.arch})`;
}

function signedFeed(channel: FeedChannel, target: FeedTarget, store: UpdateStateFile): SignedFeed {
	return new SignedFeed({
		channel,
		target,
		store,
		keys: FEED_PUBLIC_KEYS,
		userAgent: userAgent(),
		fetch: (url, init) =>
			net.fetch(url, {...init, cache: 'no-store', redirect: 'error', bypassCustomProtocolHandlers: true}),
	});
}

function velopackBackend(channel: FeedChannel, store: UpdateStateFile): VelopackBackend {
	const feed = signedFeed(channel, 'win32/x64', store);
	const {HttpSource, UpdateManager} = requireModule('velopack') as typeof import('velopack');
	const headers = [{Name: 'User-Agent', Value: userAgent()}];
	const options = {AllowVersionDowngrade: false, MaximumDeltasBeforeFallback: 10};
	// HttpSource's timeout covers connect plus the whole transfer, so the package downloads get their own
	// manager with none (TimeoutMilliseconds 0 never times out).
	const checker: VelopackManagerLike = new UpdateManager(
		new HttpSource(feed.baseUrl, {Headers: headers, TimeoutMilliseconds: FEED_TIMEOUT_MS}),
		options,
	);
	const downloader: VelopackManagerLike = new UpdateManager(
		new HttpSource(feed.baseUrl, {Headers: headers, TimeoutMilliseconds: 0}),
		options,
	);
	return new VelopackBackend({
		feed,
		store,
		checker,
		downloader,
		// Velopack's root is the folder above current\, and it keeps full packages in root\packages (W3-3).
		packagesDir: path.resolve(path.dirname(process.execPath), '..', 'packages'),
		quit: () => app.quit(),
		logger,
	});
}

interface PromptStrings {
	readonly downloadMessage: (label: string, size: string) => string;
	readonly downloadDetail: string;
	readonly download: string;
	readonly notNow: string;
	readonly installMessage: (label: string) => string;
	readonly restartNow: string;
	readonly later: string;
	readonly discarded: string;
	readonly manualMessage: (label: string) => string;
	readonly manualDetail: string;
	readonly openDownloadPage: string;
}

const PT_BR: PromptStrings = {
	downloadMessage: (label, size) => `Nova versão do tetatet: ${label}. Baixar agora (${size})?`,
	downloadDetail: 'Você pode continuar usando o app.',
	download: 'Baixar',
	notNow: 'Agora não',
	installMessage: (label) => `A atualização ${label} foi baixada. Instalar e reiniciar o tetatet agora?`,
	restartNow: 'Reiniciar agora',
	later: 'Depois',
	discarded: 'A atualização não passou na verificação e foi descartada.',
	manualMessage: (label) => `Nova versão do tetatet: ${label}.`,
	manualDetail: 'Não foi possível atualizar daqui. Baixe a nova versão na página de download.',
	openDownloadPage: 'Abrir página de download',
};

const EN: PromptStrings = {
	downloadMessage: (label, size) => `New tetatet version: ${label}. Download now (${size})?`,
	downloadDetail: 'You can keep using the app.',
	download: 'Download',
	notNow: 'Not now',
	installMessage: (label) => `The ${label} update has been downloaded. Install it and restart tetatet now?`,
	restartNow: 'Restart now',
	later: 'Later',
	discarded: 'The update failed verification and was discarded.',
	manualMessage: (label) => `New tetatet version: ${label}.`,
	manualDetail: 'This copy cannot update itself. Get the new version from the download page.',
	openDownloadPage: 'Open download page',
};

function isPortuguese(): boolean {
	return app.getLocale().toLowerCase().startsWith('pt');
}

class ElectronPrompts implements UpdatePrompts {
	private release: (() => void) | null = null;

	private strings(): PromptStrings {
		return isPortuguese() ? PT_BR : EN;
	}

	private notify(body: string): Notification | null {
		if (!Notification.isSupported()) return null;
		try {
			const notification = new Notification({title: 'tetatet', body});
			notification.show();
			return notification;
		} catch (error) {
			logger.warn('Could not show the update notification', error);
			return null;
		}
	}

	// With the window hidden in the tray, only the notification shows; the dialog waits for a click on
	// it, for the window to show, or for the tray or update icon.
	private waitForWindow(notification: Notification | null): Promise<void> {
		const window = getMainWindow();
		if (window == null || window.isDestroyed() || window.isVisible()) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const go = (): void => {
				if (this.release !== go) return;
				this.release = null;
				window.removeListener('show', go);
				resolve();
			};
			this.release = go;
			window.once('show', go);
			notification?.once('click', () => {
				showWindow();
				go();
			});
		});
	}

	private async ask(message: string, detail: string | undefined, buttons: [string, string]): Promise<boolean> {
		const notification = this.notify(message);
		await this.waitForWindow(notification);
		const {response} = await dialog.showMessageBox({
			type: 'info',
			title: 'tetatet',
			message,
			detail,
			buttons,
			defaultId: 0,
			cancelId: 1,
			noLink: true,
		});
		return response === 0;
	}

	public askDownload(offer: UpdateOffer): Promise<boolean> {
		const strings = this.strings();
		const size = formatDownloadSize(offer.downloadBytes, isPortuguese());
		return this.ask(strings.downloadMessage(offer.label, size), strings.downloadDetail, [
			strings.download,
			strings.notNow,
		]);
	}

	public askInstall(offer: UpdateOffer): Promise<boolean> {
		const strings = this.strings();
		return this.ask(strings.installMessage(offer.label), undefined, [strings.restartNow, strings.later]);
	}

	public bringForward(): void {
		this.release?.();
	}

	public notifyDiscarded(): void {
		this.notify(this.strings().discarded);
	}

	public offerDownloadPage(offer: UpdateOffer): void {
		const strings = this.strings();
		void this.ask(strings.manualMessage(offer.label), strings.manualDetail, [strings.openDownloadPage, strings.later])
			.then((open) => (open ? openExternalDeduped(DOWNLOAD_PAGE_URL) : undefined))
			.catch((error: unknown) => logger.warn('The download page prompt failed', error));
	}

	public progress(percent: number | null): void {
		const window = getMainWindow();
		if (window == null || window.isDestroyed()) return;
		window.setProgressBar(percent == null ? -1 : Math.max(0, Math.min(1, percent / 100)));
	}
}

let started = false;

export async function startShellUpdater(): Promise<void> {
	if (started) return;
	if (shouldDisableModuleUpdatesForLaunch()) {
		logger.info('Updates are turned off for this launch');
		return;
	}
	await app.whenReady();
	if (!app.hasSingleInstanceLock()) return;
	const plan = resolveShellUpdatePlan();
	if (plan.capability !== ShellUpdateCapability.SELF_UPDATE || plan.updater === 'electron') {
		logger.info('This install does not update itself', {plan});
		return;
	}
	if (process.arch !== 'x64') {
		logger.info('No update feed for this architecture', {arch: process.arch});
		return;
	}
	started = true;
	const channel = readUpdateChannel();
	const store = new UpdateStateFile(path.join(app.getPath('userData'), STATE_FILE_NAME), logger);
	const backend =
		plan.updater === 'appimage'
			? new AppImageBackend({
					feed: signedFeed(channel, 'linux/x64', store),
					store,
					target: plan.target,
					appVersion: () => app.getVersion(),
					fetch: (input, init) =>
						moduleNetworkFetch(input, {...init, headers: {...init?.headers, 'User-Agent': userAgent()}}),
					relaunch: relaunchStableLaunchPath,
					quit: () => app.quit(),
					logger,
				})
			: velopackBackend(channel, store);
	const timing = resolveTestTiming(channel, process.env[TEST_INTERVAL_ENV]);
	logger.info('Starting', {channel, updater: plan.updater, intervalMs: timing.intervalMs ?? DEFAULT_TIMING.intervalMs});
	const updater = new ShellUpdater({
		backend,
		prompts: new ElectronPrompts(),
		memory: store,
		gate: {publish: publishDesktopUpdateCheck, start: startDesktopUpdate},
		clock: {
			now: () => Date.now(),
			setTimeout: (callback, ms) => {
				const handle = setTimeout(callback, ms);
				handle.unref();
				return handle;
			},
			clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
			random: () => Math.random(),
		},
		logger,
		timing,
	});
	armDesktopUpdate({check: (manual) => updater.check(manual), start: () => updater.start()});
	await updater.init();
	onMainWindowReady(() => updater.scheduleFirstCheck(FIRST_CHECK_DELAY_MS));
	powerMonitor.on('resume', () => updater.resumed());
	let online = net.isOnline();
	const onlinePoll = setInterval(() => {
		const now = net.isOnline();
		if (now && !online) updater.networkReturned();
		online = now;
	}, ONLINE_POLL_MS);
	onlinePoll.unref();
	app.once('will-quit', () => {
		clearInterval(onlinePoll);
		updater.stop();
	});
}
