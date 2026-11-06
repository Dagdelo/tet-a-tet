// SPDX-License-Identifier: AGPL-3.0-or-later
import {expect, it} from 'vitest';
import {memberWindowKey, recentPlaysKey, soundboardReportEvidenceKey} from '../SoundboardKeys';

it('builds evidence keys under the report deletion prefix', () => {
	const hash = 'abc';
	const key = soundboardReportEvidenceKey(5n, hash);
	expect(key).toBe(`reports/5/soundboard/${hash}.wav`);
	expect(key.startsWith(`reports/${5n}/soundboard/`)).toBe(true);
});

it('keeps recent plays in the user hash slot', () => {
	expect(recentPlaysKey('42')).toBe('{sb:u:42}:recent');
	expect(memberWindowKey('42')).toContain('{sb:u:42}');
});
