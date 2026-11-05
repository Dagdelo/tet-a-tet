// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SOUND_BUSY_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_APPROVE_FULL_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_GONE_ERROR_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {
	approveDraftFromSound,
	buildApproveBody,
	buildRejectBody,
	createSuggestionsRefresher,
	getSuggestionErrorOutcome,
	getSuggestionRowButtons,
	isApproveDraftValid,
	shouldPollSuggestions,
	showMakeDefaultSwitch,
	sortSuggestions,
} from '@app/features/tetatet/soundboard/settings/SoundboardSuggestionsModel';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {SoundboardSuggestionEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR: {id: 'max-defaults', message: 'max defaults'},
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR: {id: 'no-permission', message: 'no permission'},
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR: {id: 'save-failed', message: 'save failed'},
	SOUNDBOARD_SOUND_BUSY_DESCRIPTOR: {id: 'busy', message: 'busy'},
	SOUNDBOARD_SUGGESTION_APPROVE_FULL_ERROR_DESCRIPTOR: {id: 'approve-full', message: 'approve full'},
	SOUNDBOARD_SUGGESTION_GONE_ERROR_DESCRIPTOR: {id: 'gone', message: 'gone'},
}));

function sound(extra: Partial<SoundboardSoundEntry> = {}): SoundboardSoundEntry {
	return {
		id: '1',
		name: 'airhorn',
		emoji: '📯',
		creator_id: '9',
		duration_ms: 2000,
		is_default: false,
		...extra,
	} as SoundboardSoundEntry;
}

function entry(id: string, suggestedAt: string): SoundboardSuggestionEntry {
	return {
		sound: sound({id}),
		status: 'pending',
		suggested_at: suggestedAt,
		reviewed_by: null,
		reviewed_at: null,
		reason: null,
	};
}

describe('sortSuggestions', () => {
	it('puts the oldest first and does not mutate the input', () => {
		const input = [
			entry('3', '2026-01-03T00:00:00.000Z'),
			entry('1', '2026-01-01T00:00:00.000Z'),
			entry('2', '2026-01-02T00:00:00.000Z'),
		];
		expect(sortSuggestions(input).map((e) => e.sound.id)).toEqual(['1', '2', '3']);
		expect(input.map((e) => e.sound.id)).toEqual(['3', '1', '2']);
	});

	it('breaks ties by numeric ID order', () => {
		const at = '2026-01-01T00:00:00.000Z';
		expect(sortSuggestions([entry('100', at), entry('20', at)]).map((e) => e.sound.id)).toEqual(['20', '100']);
	});
});

describe('getSuggestionRowButtons', () => {
	it('shows all three buttons to a reviewer', () => {
		expect(getSuggestionRowButtons({canReview: true, busy: false})).toEqual({
			preview: true,
			approve: true,
			reject: true,
		});
	});

	it('hides approve and reject without review access', () => {
		expect(getSuggestionRowButtons({canReview: false, busy: false})).toEqual({
			preview: true,
			approve: false,
			reject: false,
		});
	});

	it('hides approve and reject while a request is running', () => {
		expect(getSuggestionRowButtons({canReview: true, busy: true})).toEqual({
			preview: true,
			approve: false,
			reject: false,
		});
	});
});

describe('showMakeDefaultSwitch', () => {
	it('needs MANAGE_EXPRESSIONS', () => {
		expect(showMakeDefaultSwitch({canManage: true})).toBe(true);
		expect(showMakeDefaultSwitch({canManage: false})).toBe(false);
	});
});

describe('approve draft', () => {
	it('prefills name and emoji and leaves default off', () => {
		expect(approveDraftFromSound(sound())).toEqual({name: 'airhorn', emoji: '📯', isDefault: false});
		expect(approveDraftFromSound(sound({emoji: null}))).toEqual({name: 'airhorn', emoji: '', isDefault: false});
	});

	it('is invalid with a blank name', () => {
		expect(isApproveDraftValid({name: '   ', emoji: '', isDefault: false})).toBe(false);
		expect(isApproveDraftValid({name: 'x', emoji: '', isDefault: false})).toBe(true);
	});
});

describe('buildApproveBody', () => {
	it('is empty when nothing changed', () => {
		expect(buildApproveBody(sound(), approveDraftFromSound(sound()), true)).toEqual({});
	});

	it('omits unchanged fields', () => {
		expect(buildApproveBody(sound(), {name: 'horn', emoji: '📯', isDefault: false}, true)).toEqual({name: 'horn'});
		expect(buildApproveBody(sound(), {name: 'airhorn', emoji: '🎺', isDefault: false}, true)).toEqual({emoji: '🎺'});
	});

	it('trims the name and sends null when the emoji is cleared', () => {
		expect(buildApproveBody(sound(), {name: '  horn  ', emoji: ' ', isDefault: false}, false)).toEqual({
			name: 'horn',
			emoji: null,
		});
	});

	it('does not send an emoji when there was none and none was set', () => {
		const bare = sound({emoji: null});
		expect(buildApproveBody(bare, approveDraftFromSound(bare), false)).toEqual({});
	});

	it('sends is_default only with MANAGE_EXPRESSIONS', () => {
		const draft = {name: 'airhorn', emoji: '📯', isDefault: true};
		expect(buildApproveBody(sound(), draft, true)).toEqual({is_default: true});
		expect(buildApproveBody(sound(), draft, false)).toEqual({});
	});
});

describe('buildRejectBody', () => {
	it('omits an empty reason', () => {
		expect(buildRejectBody('')).toEqual({});
		expect(buildRejectBody('   ')).toEqual({});
	});

	it('trims the reason', () => {
		expect(buildRejectBody('  too loud ')).toEqual({reason: 'too loud'});
	});
});

describe('getSuggestionErrorOutcome', () => {
	it('maps every route code', () => {
		expect(getSuggestionErrorOutcome(SoundboardErrorCodes.UNKNOWN_SOUND)).toEqual({
			message: SOUNDBOARD_SUGGESTION_GONE_ERROR_DESCRIPTOR,
			reload: true,
		});
		expect(getSuggestionErrorOutcome(SoundboardErrorCodes.MAX_SOUNDS)).toEqual({
			message: SOUNDBOARD_SUGGESTION_APPROVE_FULL_ERROR_DESCRIPTOR,
			reload: false,
		});
		expect(getSuggestionErrorOutcome(SoundboardErrorCodes.MAX_DEFAULTS)).toEqual({
			message: SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR,
			reload: false,
		});
		expect(getSuggestionErrorOutcome(SoundboardErrorCodes.MISSING_PERMISSION)).toEqual({
			message: SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
			reload: false,
		});
		expect(getSuggestionErrorOutcome(SoundboardErrorCodes.SOUND_BUSY)).toEqual({
			message: SOUNDBOARD_SOUND_BUSY_DESCRIPTOR,
			reload: false,
		});
	});

	it('falls back to the generic failure for the unavailable and unknown-guild codes', () => {
		for (const code of [SoundboardErrorCodes.UNAVAILABLE, SoundboardErrorCodes.UNKNOWN_GUILD, 'SOMETHING_ELSE', null]) {
			expect(getSuggestionErrorOutcome(code)).toEqual({message: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR, reload: false});
		}
	});
});

describe('shouldPollSuggestions', () => {
	it('polls only for a reviewer in a focused window', () => {
		expect(shouldPollSuggestions({canReview: true, focused: true})).toBe(true);
		expect(shouldPollSuggestions({canReview: true, focused: false})).toBe(false);
		expect(shouldPollSuggestions({canReview: false, focused: true})).toBe(false);
	});
});

describe('createSuggestionsRefresher', () => {
	interface Deferred {
		snapshot: Array<string>;
		resolve: () => void;
	}

	function setup(initial: Array<string>) {
		let server = [...initial];
		let shown: Array<string> = [...initial];
		const requests: Array<Deferred> = [];
		const load = () =>
			new Promise<void>((resolve) => {
				const snapshot = [...server];
				requests.push({
					snapshot,
					resolve: () => {
						shown = snapshot;
						resolve();
					},
				});
			});
		return {
			refresher: createSuggestionsRefresher(load),
			requests,
			shown: () => shown,
			serverRemove: (id: string) => {
				server = server.filter((item) => item !== id);
			},
			serverAdd: (id: string) => {
				server = [...server, id];
			},
		};
	}

	const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

	it('runs a fresh load after a mutation and does not resolve before it lands', async () => {
		const t = setup(['a', 'b']);
		t.serverRemove('a');
		t.serverAdd('c');
		let done = false;
		const pending = t.refresher.afterMutation().then(() => {
			done = true;
		});
		await tick();
		expect(t.requests).toHaveLength(1);
		expect(done).toBe(false);
		t.requests[0]?.resolve();
		await pending;
		expect(t.shown()).toEqual(['b', 'c']);
	});

	it('discards a pre-mutation poll that finishes after the mutation', async () => {
		const t = setup(['a', 'b']);
		const poll = t.refresher.refresh();
		await tick();
		t.serverRemove('a');
		const mutated = t.refresher.afterMutation();
		await tick();
		expect(t.requests).toHaveLength(1);
		t.requests[0]?.resolve();
		await tick();
		expect(t.requests).toHaveLength(2);
		t.requests[1]?.resolve();
		await Promise.all([poll, mutated]);
		expect(t.shown()).toEqual(['b']);
	});

	it('reloads when a manual refresh started before a mutation settles after it', async () => {
		const t = setup(['a', 'b']);
		const manual = t.refresher.refresh();
		await tick();
		t.serverRemove('b');
		const mutated = t.refresher.afterMutation();
		t.requests[0]?.resolve();
		await tick();
		t.requests[1]?.resolve();
		await Promise.all([manual, mutated]);
		expect(t.shown()).toEqual(['a']);
		expect(t.requests).toHaveLength(2);
	});

	it('loops until no mutation lands during the reload', async () => {
		const t = setup(['a', 'b', 'c']);
		t.serverRemove('a');
		const first = t.refresher.afterMutation();
		await tick();
		t.serverRemove('b');
		const second = t.refresher.afterMutation();
		t.requests[0]?.resolve();
		await tick();
		t.requests[1]?.resolve();
		await tick();
		t.requests[2]?.resolve();
		await Promise.all([first, second]);
		expect(t.shown()).toEqual(['c']);
	});

	it('does not add extra loads for a plain refresh', async () => {
		const t = setup(['a']);
		const poll = t.refresher.refresh();
		await tick();
		t.requests[0]?.resolve();
		await poll;
		expect(t.requests).toHaveLength(1);
	});
});
