// SPDX-License-Identifier: AGPL-3.0-or-later
import {describe, expect, it} from 'vitest';
import {evaluateSoundPlayability} from '../SoundboardPlayability';
import type {TetatetSoundRow} from '../SoundboardTables';

const personal = {state: 'live', owner_kind: 'user', owner_id: 1n} as TetatetSoundRow;
const guild = {...personal, owner_kind: 'guild', owner_id: 2n} as TetatetSoundRow;
const base = {senderId: '1', guildId: '2', allowPersonal: true};

describe('sound playability', () => {
	it.each([
		[null, base, 'not_playable'],
		[{...guild, state: 'deleted'}, base, 'not_playable'],
		[{...personal, state: 'deleting'}, base, 'not_playable'],
		[personal, base, 'ok'],
		[personal, {...base, senderId: '3', allowPersonal: false}, 'not_playable'],
		[personal, {...base, allowPersonal: false}, 'personal_disabled'],
		[personal, {...base, guildId: null, allowPersonal: false}, 'ok'],
		[guild, {...base, allowPersonal: false}, 'ok'],
		[guild, {...base, guildId: null}, 'not_playable'],
		[guild, {...base, guildId: '3'}, 'not_playable'],
		[guild, {...base, guildId: null, isFavorite: true, senderMemberOfOwner: true}, 'ok'],
		[guild, {...base, guildId: '3', isFavorite: true, senderMemberOfOwner: true}, 'ok'],
		[
			guild,
			{...base, guildId: '3', isFavorite: true, senderMemberOfOwner: true, allowExternal: false},
			'external_disabled',
		],
		[guild, {...base, guildId: '3', isFavorite: true, senderMemberOfOwner: true, blockedHere: true}, 'blocked'],
		[
			guild,
			{...base, guildId: '3', isFavorite: true, senderMemberOfOwner: true, blockedHere: true, allowExternal: false},
			'external_disabled',
		],
		[
			guild,
			{...base, guildId: '3', blockedHere: true, allowExternal: false, senderMemberOfOwner: true},
			'not_playable',
		],
		[guild, {...base, guildId: '3', isFavorite: true}, 'not_playable'],
		[guild, {...base, blockedHere: true}, 'blocked'],
		[personal, {...base, blockedHere: true}, 'ok'],
	] as const)('evaluates %s with %s as %s', (sound, input, expected) => {
		expect(evaluateSoundPlayability({...input, sound})).toBe(expected);
	});
});
