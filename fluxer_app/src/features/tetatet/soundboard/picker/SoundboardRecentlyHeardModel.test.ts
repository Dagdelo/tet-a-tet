// SPDX-License-Identifier: AGPL-3.0-or-later

import {buildRecentlyHeardRows} from '@app/features/tetatet/soundboard/picker/SoundboardRecentlyHeardModel';
import type {SoundboardHeardEntry} from '@app/features/tetatet/soundboard/state/SoundboardRecentlyHeard';
import {describe, expect, it} from 'vitest';

function heard(soundId: string, senderId: string): SoundboardHeardEntry {
	return {soundId, name: `sound ${soundId}`, ownerKind: 'user', ownerId: senderId, senderId, heardAt: 1};
}

const names: Record<string, string> = {'10': 'Ana', '11': 'Bia'};
const resolve = (userId: string) => names[userId] ?? null;

describe('buildRecentlyHeardRows', () => {
	it('keeps the order of the entries', () => {
		const rows = buildRecentlyHeardRows([heard('a', '11'), heard('b', '10'), heard('c', '11')], resolve, '200');
		expect(rows.map((row) => row.soundId)).toEqual(['a', 'b', 'c']);
		expect(rows[0]).toEqual({soundId: 'a', soundName: 'sound a', senderName: 'Bia'});
	});

	it('drops entries the current user sent', () => {
		const rows = buildRecentlyHeardRows([heard('a', '200'), heard('b', '10')], resolve, '200');
		expect(rows.map((row) => row.soundId)).toEqual(['b']);
	});

	it('falls back to the user ID when the sender is unknown', () => {
		const rows = buildRecentlyHeardRows([heard('a', '999')], resolve, '200');
		expect(rows[0].senderName).toBe('999');
	});
});
