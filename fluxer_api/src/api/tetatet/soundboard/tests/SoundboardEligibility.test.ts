// SPDX-License-Identifier: AGPL-3.0-or-later
import {describe, expect, it} from 'vitest';
import {evaluateDmRoster, evaluateGuildRoster} from '../SoundboardEligibility';

const entry = (userId: string, connectionId = userId, selfDeaf = false, deaf = false) => ({
	userId,
	connectionId,
	channelId: '1',
	selfDeaf,
	deaf,
});
const evaluate = (
	entries: Array<ReturnType<typeof entry>>,
	connectionId = 'a',
	blockingSenderIds = new Set<string>(),
) => evaluateDmRoster({entries, senderId: 'a', connectionId, blockingSenderIds});
describe('DM eligibility', () => {
	it('deduplicates and excludes deafened users and inbound blockers', () => {
		expect(
			evaluate([entry('a'), entry('a', 'a2'), entry('b'), entry('c', 'c', true), entry('d')], 'a', new Set(['b']))
				.recipients,
		).toEqual(['a', 'd']);
	});
	it('requires the exact sender connection and rejects either deaf flag', () => {
		expect(evaluate([entry('a')], 'other').sender).toBe('not_in_call');
		expect(evaluate([entry('a', 'a', true)]).sender).toBe('deafened');
		expect(evaluate([entry('a', 'a', false, true)]).sender).toBe('deafened');
	});
	it('includes a user once if any of 100 connections can hear', () => {
		const many = Array.from({length: 100}, (_, i) => entry('b', String(i), i !== 99));
		expect(evaluate([entry('a'), ...many]).recipients).toEqual(['a', 'b']);
		expect(evaluate([entry('a'), ...many.map((e) => ({...e, selfDeaf: true}))]).recipients).toEqual(['a']);
	});
	it('handles the 50-user group DM cap', () => {
		const entries = [entry('a'), ...Array.from({length: 49}, (_, i) => entry(String(i), String(i), i < 10))];
		expect(evaluate(entries).recipients).toHaveLength(40);
		expect(evaluate(entries.map((e) => ({...e, selfDeaf: false}))).recipients).toHaveLength(50);
	});
});

describe('guild eligibility', () => {
	it('checks the exact sender connection in order', () => {
		const run = (entries: Parameters<typeof evaluateGuildRoster>[0]['entries']) =>
			evaluateGuildRoster({entries, senderId: 'a', connectionId: 'a', blockingSenderIds: new Set()}).sender;
		expect(run([])).toBe('not_in_call');
		expect(run([{...entry('a'), selfDeaf: true, mute: true}])).toBe('deafened');
		expect(run([{...entry('a'), mute: true, suppress: true}])).toBe('muted');
		expect(run([{...entry('a'), suppress: true}])).toBe('suppressed');
		expect(run([entry('a')])).toBe('ok');
	});
	it('includes muted and suppressed listeners and deduplicates connections', () => {
		const entries = [
			entry('a'),
			{...entry('b'), mute: true},
			{...entry('c'), suppress: true},
			...Array.from({length: 100}, (_, i) => entry('d', String(i), i !== 99)),
		];
		expect(
			evaluateGuildRoster({entries, senderId: 'a', connectionId: 'a', blockingSenderIds: new Set()}).recipients,
		).toEqual(['a', 'b', 'c', 'd']);
		for (const flag of ['mute', 'suppress'] as const) {
			const result = evaluateGuildRoster({
				entries: [{...entry('a'), [flag]: true}, entry('b')],
				senderId: 'a',
				connectionId: 'a',
				blockingSenderIds: new Set(),
			});
			expect(result.recipients).toEqual(['a', 'b']);
		}
	});
});
