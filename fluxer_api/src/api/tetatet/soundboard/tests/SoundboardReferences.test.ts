// SPDX-License-Identifier: AGPL-3.0-or-later
import {describe, expect, it} from 'vitest';
import {isFavoriteStale, isPinStale} from '../SoundboardReferences';
import type {TetatetSoundRow} from '../SoundboardTables';

const guild = {state: 'live', owner_kind: 'guild', owner_id: 2n, is_default: false} as TetatetSoundRow;
const personal = {...guild, owner_kind: 'user', owner_id: 1n} as TetatetSoundRow;
const memberGuildIds = new Set(['2']);
describe('soundboard references', () => {
	it.each([
		[null, true],
		[{...guild, state: 'deleted'}, true],
		[personal, true],
		[{...guild, owner_id: 3n}, true],
		[guild, false],
	] as const)('checks favorite staleness', (sound, stale) => {
		expect(isFavoriteStale({sound, memberGuildIds})).toBe(stale);
	});
	it.each([
		[null, 'default', true],
		[{...guild, state: 'deleting'}, 'default', true],
		[guild, 'default', false],
		[personal, 'personal', false],
		[{...personal, owner_id: 3n}, 'personal', true],
		[{...guild, owner_id: 3n}, 'trending', true],
		[guild, 'favorite', true],
	] as const)('checks pin staleness', (sound, kind, stale) => {
		expect(
			isPinStale({scope: '2', sound, ref: {kind, id: '4'}, userId: '1', memberGuildIds, favoriteIds: new Set()}),
		).toBe(stale);
	});
	it('keeps a favorite pin when the favorite exists', () => {
		expect(
			isPinStale({
				scope: '2',
				sound: guild,
				ref: {kind: 'favorite', id: '4'},
				userId: '1',
				memberGuildIds,
				favoriteIds: new Set(['4']),
			}),
		).toBe(false);
	});
	it('requires a favorite for a guild sound outside its own scope', () => {
		const args = {sound: guild, ref: {kind: 'community' as const, id: '4'}, userId: '1', memberGuildIds};
		expect(isPinStale({...args, scope: '2', favoriteIds: new Set()})).toBe(false);
		expect(isPinStale({...args, scope: 'dm', favoriteIds: new Set()})).toBe(true);
		expect(isPinStale({...args, scope: 'dm', favoriteIds: new Set(['4'])})).toBe(false);
	});
});
