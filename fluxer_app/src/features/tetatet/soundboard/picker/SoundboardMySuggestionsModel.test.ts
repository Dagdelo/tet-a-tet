// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	buildMySuggestionRows,
	suggestionRowActions,
} from '@app/features/tetatet/soundboard/picker/SoundboardMySuggestionsModel';
import type {SoundboardSuggestionEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {describe, expect, it} from 'vitest';

function suggestion(
	id: string,
	status: SoundboardSuggestionEntry['status'],
	suggestedAt: string,
	reason: string | null = null,
): SoundboardSuggestionEntry {
	return {
		sound: {id, name: `s${id}`, hash: 'a'.repeat(64)},
		status,
		suggested_at: suggestedAt,
		reviewed_by: null,
		reviewed_at: null,
		reason,
	} as SoundboardSuggestionEntry;
}

describe('buildMySuggestionRows', () => {
	it('sorts newest first without mutating the input', () => {
		const input = [
			suggestion('1', 'pending', '2026-01-01T00:00:00.000Z'),
			suggestion('2', 'approved', '2026-03-01T00:00:00.000Z'),
			suggestion('3', 'rejected', '2026-02-01T00:00:00.000Z'),
		];
		expect(buildMySuggestionRows(input).map((r) => r.soundId)).toEqual(['2', '3', '1']);
		expect(input.map((e) => e.sound.id)).toEqual(['1', '2', '3']);
	});
});

describe('suggestionRowActions', () => {
	const at = '2026-01-01T00:00:00.000Z';

	it('lets pending suggestions be previewed and withdrawn', () => {
		expect(suggestionRowActions(suggestion('1', 'pending', at))).toEqual({
			canPreview: true,
			canWithdraw: true,
			reason: null,
		});
	});

	it('lets approved suggestions be previewed only', () => {
		expect(suggestionRowActions(suggestion('1', 'approved', at))).toEqual({
			canPreview: true,
			canWithdraw: false,
			reason: null,
		});
	});

	it('shows the reason only for rejected suggestions', () => {
		expect(suggestionRowActions(suggestion('1', 'rejected', at, 'Too loud'))).toEqual({
			canPreview: false,
			canWithdraw: false,
			reason: 'Too loud',
		});
		expect(suggestionRowActions(suggestion('1', 'rejected', at)).reason).toBeNull();
		expect(suggestionRowActions(suggestion('1', 'withdrawn', at, 'stale')).reason).toBeNull();
	});

	it('offers no actions for withdrawn suggestions', () => {
		expect(suggestionRowActions(suggestion('1', 'withdrawn', at))).toEqual({
			canPreview: false,
			canWithdraw: false,
			reason: null,
		});
	});
});
