// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	canEditGuildSound,
	getSoundboardSettingsAccess,
} from '@app/features/tetatet/soundboard/settings/SoundboardSettingsAccess';
import {describe, expect, it} from 'vitest';

describe('getSoundboardSettingsAccess', () => {
	const cases: Array<[boolean, boolean, boolean]> = [];
	for (const canCreate of [false, true]) {
		for (const canManage of [false, true]) {
			for (const canManageGuild of [false, true]) cases.push([canCreate, canManage, canManageGuild]);
		}
	}
	for (const [canCreate, canManage, canManageGuild] of cases) {
		it(`maps create=${canCreate} manage=${canManage} guild=${canManageGuild}`, () => {
			expect(getSoundboardSettingsAccess({canCreate, canManage, canManageGuild})).toEqual({
				showSounds: canCreate || canManage || canManageGuild,
				canUpload: canCreate,
				canToggleDefaults: canManage,
				showPolicy: canManageGuild,
				canBlock: canManage,
				canReviewSuggestions: canCreate,
			});
		});
	}

	it('gives only MANAGE_EXPRESSIONS sounds and defaults, no upload and no policy', () => {
		expect(getSoundboardSettingsAccess({canCreate: false, canManage: true, canManageGuild: false})).toEqual({
			showSounds: true,
			canUpload: false,
			canToggleDefaults: true,
			showPolicy: false,
			canBlock: true,
			canReviewSuggestions: false,
		});
	});

	it('gives only MANAGE_GUILD sounds and policy, no upload and no defaults', () => {
		expect(getSoundboardSettingsAccess({canCreate: false, canManage: false, canManageGuild: true})).toEqual({
			showSounds: true,
			canUpload: false,
			canToggleDefaults: false,
			showPolicy: true,
			canBlock: false,
			canReviewSuggestions: false,
		});
	});

	it('gives only CREATE_EXPRESSIONS upload', () => {
		expect(getSoundboardSettingsAccess({canCreate: true, canManage: false, canManageGuild: false})).toEqual({
			showSounds: true,
			canUpload: true,
			canToggleDefaults: false,
			showPolicy: false,
			canBlock: false,
			canReviewSuggestions: true,
		});
	});
});

describe('canEditGuildSound', () => {
	const own = {currentUserId: 'u1', creatorId: 'u1'};
	const other = {currentUserId: 'u1', creatorId: 'u2'};

	it('lets MANAGE_EXPRESSIONS edit own and others', () => {
		expect(canEditGuildSound({canCreate: false, canManage: true, ...own})).toBe(true);
		expect(canEditGuildSound({canCreate: false, canManage: true, ...other})).toBe(true);
	});

	it('lets CREATE_EXPRESSIONS edit own only', () => {
		expect(canEditGuildSound({canCreate: true, canManage: false, ...own})).toBe(true);
		expect(canEditGuildSound({canCreate: true, canManage: false, ...other})).toBe(false);
	});

	it('lets MANAGE_GUILD alone edit nothing', () => {
		expect(canEditGuildSound({canCreate: false, canManage: false, ...own})).toBe(false);
		expect(canEditGuildSound({canCreate: false, canManage: false, ...other})).toBe(false);
	});

	it('does not match an unknown current user', () => {
		expect(canEditGuildSound({canCreate: true, canManage: false, currentUserId: null, creatorId: 'u1'})).toBe(false);
	});
});
