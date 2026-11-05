// SPDX-License-Identifier: AGPL-3.0-or-later

import Updater from '@app/features/app/state/Updater';
import {getProtectedLocalStorage} from '@app/features/platform/state/ProtectedWebStorage';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	CHANGELOG_URL,
	type DismissRecord,
	parseDismissRecord,
	SNOOZE_MS,
	STORAGE_KEY,
	shouldShowPrompt,
	versionKey,
} from '@app/features/tetatet/updater/DesktopUpdatePromptPolicy';
import {isDesktop, openExternalUrl} from '@app/features/ui/utils/NativeUtils';
import {makeAutoObservable, runInAction} from 'mobx';

const logger = new Logger('DesktopUpdatePrompt');
const MAX_TIMER_MS = 2 ** 31 - 1;

function readRecord(): DismissRecord | null {
	try {
		return parseDismissRecord(getProtectedLocalStorage()?.getItem(STORAGE_KEY) ?? null);
	} catch (error) {
		logger.debug('Could not read the update prompt snooze', error);
		return null;
	}
}

function writeRecord(record: DismissRecord): void {
	try {
		getProtectedLocalStorage()?.setItem(STORAGE_KEY, JSON.stringify(record));
	} catch (error) {
		logger.debug('Could not save the update prompt snooze', error);
	}
}

class DesktopUpdatePromptState {
	record: DismissRecord | null = readRecord();
	now = Date.now();
	starting = false;
	private expiryTimer: ReturnType<typeof setTimeout> | null = null;

	constructor() {
		makeAutoObservable<DesktopUpdatePromptState, 'expiryTimer'>(this, {expiryTimer: false}, {autoBind: true});
		this.scheduleExpiry();
	}

	get availableVersion(): string | null {
		return Updater.displayVersion;
	}

	get visible(): boolean {
		return shouldShowPrompt({
			isDesktop: isDesktop(),
			available: Updater.desktopUpdateAvailable,
			updating: Updater.desktopUpdateInProgress,
			availableVersion: this.availableVersion,
			currentVersion: Updater.currentVersion,
			record: this.record,
			now: this.now,
		});
	}

	refreshClock(): void {
		this.now = Date.now();
		this.scheduleExpiry();
	}

	later(): void {
		const now = Date.now();
		const record = {version: versionKey(this.availableVersion), at: now};
		this.now = now;
		this.record = record;
		writeRecord(record);
		this.scheduleExpiry();
	}

	openChangelog(): void {
		void openExternalUrl(CHANGELOG_URL).catch((error: unknown) => {
			logger.warn('Failed to open the changelog', error);
		});
	}

	async updateNow(): Promise<void> {
		if (this.starting) return;
		this.starting = true;
		try {
			await Updater.applyUpdate();
		} catch (error) {
			logger.warn('Failed to start the desktop update from the prompt', error);
		} finally {
			runInAction(() => {
				this.starting = false;
			});
		}
	}

	private scheduleExpiry(): void {
		if (this.expiryTimer != null) {
			clearTimeout(this.expiryTimer);
			this.expiryTimer = null;
		}
		if (this.record == null) return;
		const remaining = this.record.at + SNOOZE_MS - Date.now();
		if (remaining <= 0) return;
		this.expiryTimer = setTimeout(
			() => {
				this.expiryTimer = null;
				runInAction(() => this.refreshClock());
			},
			Math.min(remaining + 1000, MAX_TIMER_MS),
		);
	}
}

export default new DesktopUpdatePromptState();
