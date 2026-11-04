// SPDX-License-Identifier: AGPL-3.0-or-later
import {afterEach, expect, it, vi} from 'vitest';
import {
	countLiveForQuotaScope,
	defaultsQuotaScope,
	guildQuotaScope,
	parseQuotaScope,
	personalQuotaScope,
} from '../SoundboardQuotaScopes';
import {SoundboardReferenceRepository} from '../SoundboardReferenceRepository';
import {SoundboardRepository} from '../SoundboardRepository';

afterEach(() => vi.restoreAllMocks());
it('builds and parses each scope and rejects unknown scopes', () => {
	expect(personalQuotaScope(1n)).toBe('user:1');
	expect(guildQuotaScope('2')).toBe('guild:2');
	expect(defaultsQuotaScope(3n)).toBe('def:3');
	expect(parseQuotaScope('def:3')).toEqual({kind: 'def', id: 3n});
	expect(parseQuotaScope('foo:1')).toBeNull();
});
it('counts only live rows of the requested owner and defaults', async () => {
	const spy = vi.spyOn(SoundboardRepository.prototype, 'listByOwner').mockResolvedValue([
		{state: 'live', is_default: true},
		{state: 'live', is_default: false},
		{state: 'deleted', is_default: true},
		{state: 'deleting', is_default: true},
	] as Awaited<ReturnType<SoundboardRepository['listByOwner']>>);
	expect(await countLiveForQuotaScope('user:1')).toBe(2);
	expect(spy).toHaveBeenLastCalledWith('user', 1n);
	expect(await countLiveForQuotaScope('guild:1')).toBe(2);
	expect(await countLiveForQuotaScope('def:1')).toBe(1);
	expect(spy).toHaveBeenLastCalledWith('guild', 1n);
	expect(await countLiveForQuotaScope('foo:1')).toBeNull();
});

it('counts every favorite row in the fav scope', async () => {
	expect(parseQuotaScope('fav:5')).toEqual({kind: 'fav', id: 5n});
	const spy = vi
		.spyOn(SoundboardReferenceRepository.prototype, 'listFavorites')
		.mockResolvedValue([{sound_id: 1n}, {sound_id: 2n}, {sound_id: 3n}] as never);
	expect(await countLiveForQuotaScope('fav:5')).toBe(3);
	expect(spy).toHaveBeenCalledWith(5n);
});
