// SPDX-License-Identifier: AGPL-3.0-or-later

import SoundboardSeenPlays from '@app/features/tetatet/soundboard/state/SoundboardSeenPlays';
import {beforeEach, describe, expect, it} from 'vitest';

describe('SoundboardSeenPlays', () => {
	beforeEach(() => {
		SoundboardSeenPlays.reset();
	});

	it('remembers a marked id', () => {
		SoundboardSeenPlays.markSeen('a', 1000);
		expect(SoundboardSeenPlays.hasSeen('a', 1001)).toBe(true);
		expect(SoundboardSeenPlays.hasSeen('b', 1001)).toBe(false);
	});

	it('evicts the oldest entry on the 513th', () => {
		for (let i = 0; i < 513; i++) {
			SoundboardSeenPlays.markSeen(`id-${i}`, 1000);
		}
		expect(SoundboardSeenPlays.hasSeen('id-0', 1000)).toBe(false);
		expect(SoundboardSeenPlays.hasSeen('id-1', 1000)).toBe(true);
		expect(SoundboardSeenPlays.hasSeen('id-512', 1000)).toBe(true);
	});

	it('expires an entry after 60 s', () => {
		SoundboardSeenPlays.markSeen('a', 1000);
		expect(SoundboardSeenPlays.hasSeen('a', 1000 + 59_999)).toBe(true);
		expect(SoundboardSeenPlays.hasSeen('a', 1000 + 60_000)).toBe(false);
	});
});
