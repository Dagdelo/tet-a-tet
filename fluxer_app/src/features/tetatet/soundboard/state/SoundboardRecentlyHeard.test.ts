// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/app/state/ResettableStates', () => ({ResettableStates: {register: vi.fn()}}));

import SoundboardRecentlyHeard from '@app/features/tetatet/soundboard/state/SoundboardRecentlyHeard';
import {SOUNDBOARD_RECENTLY_HEARD_LIMIT} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

function entry(n: number) {
	return {
		soundId: String(n),
		name: `sound ${n}`,
		ownerKind: 'user',
		ownerId: '100',
		senderId: '100',
		heardAt: n,
	};
}

describe('SoundboardRecentlyHeard', () => {
	beforeEach(() => {
		SoundboardRecentlyHeard.reset();
	});

	it('lists entries newest first', () => {
		SoundboardRecentlyHeard.record(entry(1));
		SoundboardRecentlyHeard.record(entry(2));
		expect(SoundboardRecentlyHeard.entries.map((e) => e.soundId)).toEqual(['2', '1']);
	});

	it('drops the oldest past the limit', () => {
		for (let n = 1; n <= SOUNDBOARD_RECENTLY_HEARD_LIMIT + 1; n++) SoundboardRecentlyHeard.record(entry(n));
		const ids = SoundboardRecentlyHeard.entries.map((e) => e.soundId);
		expect(ids).toHaveLength(SOUNDBOARD_RECENTLY_HEARD_LIMIT);
		expect(ids).not.toContain('1');
		expect(ids[0]).toBe(String(SOUNDBOARD_RECENTLY_HEARD_LIMIT + 1));
	});

	it('moves a repeated sound to the front and keeps one entry', () => {
		SoundboardRecentlyHeard.record(entry(1));
		SoundboardRecentlyHeard.record(entry(2));
		SoundboardRecentlyHeard.record({...entry(1), heardAt: 99});
		expect(SoundboardRecentlyHeard.entries.map((e) => e.soundId)).toEqual(['1', '2']);
		expect(SoundboardRecentlyHeard.entries[0].heardAt).toBe(99);
	});

	it('reset empties it', () => {
		SoundboardRecentlyHeard.record(entry(1));
		SoundboardRecentlyHeard.reset();
		expect(SoundboardRecentlyHeard.entries).toEqual([]);
	});
});
