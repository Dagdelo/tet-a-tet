// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	isNewerVersion,
	isSnoozed,
	type PromptInput,
	parseDismissRecord,
	SNOOZE_MS,
	shouldShowPrompt,
	UNKNOWN_VERSION_KEY,
	versionKey,
} from '@app/features/tetatet/updater/DesktopUpdatePromptPolicy';
import {describe, expect, it} from 'vitest';

const NOW = 1_800_000_000_000;
const base: PromptInput = {
	isDesktop: true,
	available: true,
	updating: false,
	availableVersion: '1.4.0',
	currentVersion: '1.2.0',
	record: null,
	now: NOW,
};

describe('isNewerVersion', () => {
	it('compares numeric parts, not strings', () => {
		expect(isNewerVersion('1.10.0', '1.9.0')).toBe(true);
		expect(isNewerVersion('2.0.0', '1.99.99')).toBe(true);
		expect(isNewerVersion('1.2.1', '1.2.0')).toBe(true);
	});

	it('rejects the same or an older version', () => {
		expect(isNewerVersion('1.2.0', '1.2.0')).toBe(false);
		expect(isNewerVersion('v1.2.0', '1.2.0')).toBe(false);
		expect(isNewerVersion('1.1.9', '1.2.0')).toBe(false);
		expect(isNewerVersion('1.2.0-rc.1', '1.2.0')).toBe(false);
	});

	it('treats a missing version as newer, since the shell already said an update exists', () => {
		expect(isNewerVersion(null, '1.2.0')).toBe(true);
		expect(isNewerVersion('1.4.0', null)).toBe(true);
	});

	it('counts a version it cannot read as newer', () => {
		expect(isNewerVersion('nightly-2', 'nightly-1')).toBe(true);
		expect(isNewerVersion('nightly-1', 'nightly-1')).toBe(true);
	});
});

describe('parseDismissRecord', () => {
	it('reads a well-formed record', () => {
		expect(parseDismissRecord('{"version":"1.4.0","at":5}')).toEqual({version: '1.4.0', at: 5});
	});

	it.each([
		null,
		'',
		'not json',
		'[]',
		'null',
		'{"version":1,"at":5}',
		'{"version":"","at":5}',
		'{"version":"1","at":"x"}',
	])('ignores %j', (raw) => {
		expect(parseDismissRecord(raw)).toBeNull();
	});
});

describe('isSnoozed', () => {
	it('snoozes the same version for exactly 24 hours', () => {
		const record = {version: '1.4.0', at: NOW};
		expect(isSnoozed(record, '1.4.0', NOW + SNOOZE_MS - 1)).toBe(true);
		expect(isSnoozed(record, '1.4.0', NOW + SNOOZE_MS)).toBe(false);
	});

	it('does not snooze a different version', () => {
		expect(isSnoozed({version: '1.4.0', at: NOW}, '1.5.0', NOW)).toBe(false);
	});

	it('lets a snooze made before the version was known cover the version that arrives next', () => {
		expect(isSnoozed({version: UNKNOWN_VERSION_KEY, at: NOW}, '1.4.0', NOW + 1000)).toBe(true);
	});

	it('ignores a timestamp from the future', () => {
		expect(isSnoozed({version: '1.4.0', at: NOW + 5000}, '1.4.0', NOW)).toBe(false);
	});
});

describe('versionKey', () => {
	it('names a missing version', () => {
		expect(versionKey(null)).toBe(UNKNOWN_VERSION_KEY);
		expect(versionKey('  ')).toBe(UNKNOWN_VERSION_KEY);
		expect(versionKey(' 1.4.0 ')).toBe('1.4.0');
	});
});

describe('shouldShowPrompt', () => {
	it('shows for an available newer desktop update', () => {
		expect(shouldShowPrompt(base)).toBe(true);
	});

	it.each([
		['the browser', {isDesktop: false}],
		['no update', {available: false}],
		['an update in progress', {updating: true}],
		['the same version', {availableVersion: '1.2.0'}],
		['a snoozed version', {record: {version: '1.4.0', at: NOW - 1000}}],
	])('hides for %s', (_name, patch) => {
		expect(shouldShowPrompt({...base, ...patch})).toBe(false);
	});

	it('shows again for a newer version than the snoozed one', () => {
		const record = {version: '1.4.0', at: NOW - 1000};
		expect(shouldShowPrompt({...base, record, availableVersion: '1.5.0'})).toBe(true);
	});
});
