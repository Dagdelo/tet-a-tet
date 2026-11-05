// SPDX-License-Identifier: AGPL-3.0-or-later

export const SNOOZE_MS = 24 * 60 * 60 * 1000;
export const CHANGELOG_URL = 'https://tetatet.app.br/changelog';
export const UNKNOWN_VERSION_KEY = 'unknown';
export const STORAGE_KEY = 'tetatet:desktop-update-prompt:v1';

export interface DismissRecord {
	readonly version: string;
	readonly at: number;
}

export interface PromptInput {
	readonly isDesktop: boolean;
	readonly available: boolean;
	readonly updating: boolean;
	readonly availableVersion: string | null;
	readonly currentVersion: string | null;
	readonly record: DismissRecord | null;
	readonly now: number;
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)/;

function parseVersion(value: string): [number, number, number] | null {
	const match = VERSION_PATTERN.exec(value.trim());
	if (match == null) return null;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function versionKey(version: string | null): string {
	const trimmed = version?.trim() ?? '';
	return trimmed === '' ? UNKNOWN_VERSION_KEY : trimmed;
}

/**
 * True unless the candidate is known to be the same as, or older than, the running version.
 * A missing or unreadable version counts as newer, because the shell only reports
 * "available" when its own check found something to install.
 */
export function isNewerVersion(candidate: string | null, current: string | null): boolean {
	if (candidate == null || current == null) return true;
	const next = parseVersion(candidate);
	const running = parseVersion(current);
	if (next == null || running == null) return true;
	for (let index = 0; index < 3; index += 1) {
		if (next[index] !== running[index]) return next[index] > running[index];
	}
	return false;
}

export function parseDismissRecord(raw: string | null): DismissRecord | null {
	if (raw == null) return null;
	try {
		const value: unknown = JSON.parse(raw);
		if (typeof value !== 'object' || value == null) return null;
		const {version, at} = value as {version?: unknown; at?: unknown};
		if (typeof version !== 'string' || version === '') return null;
		if (typeof at !== 'number' || !Number.isFinite(at)) return null;
		return {version, at};
	} catch {
		return null;
	}
}

/**
 * A record snoozes its own version for 24 hours. A record made before the version was known
 * snoozes whatever version is reported next, because the shell's state and its version event
 * can arrive in either order. A timestamp in the future never snoozes.
 */
export function isSnoozed(record: DismissRecord | null, key: string, now: number): boolean {
	if (record == null) return false;
	if (record.version !== key && record.version !== UNKNOWN_VERSION_KEY) return false;
	const elapsed = now - record.at;
	return elapsed >= 0 && elapsed < SNOOZE_MS;
}

export function shouldShowPrompt(input: PromptInput): boolean {
	if (!input.isDesktop || !input.available || input.updating) return false;
	if (!isNewerVersion(input.availableVersion, input.currentVersion)) return false;
	return !isSnoozed(input.record, versionKey(input.availableVersion), input.now);
}
