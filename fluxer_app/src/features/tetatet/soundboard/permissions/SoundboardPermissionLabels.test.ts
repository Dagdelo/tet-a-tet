// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	getPermissionDescriptionDescriptor,
	getPermissionTitleDescriptor,
} from '@app/features/permissions/utils/PermissionLabelDescriptors';
import type {PermissionSpec} from '@app/features/permissions/utils/PermissionUtils';
import {
	generateChannelPermissionSpecs,
	generatePermissionSpec,
	getAllBotPermissions,
} from '@app/features/permissions/utils/PermissionUtils';
import {
	USE_SOUNDBOARD_CHANNEL_PERMISSION_DESCRIPTION_DESCRIPTOR,
	USE_SOUNDBOARD_GUILD_PERMISSION_DESCRIPTION_DESCRIPTOR,
	USE_SOUNDBOARD_PERMISSION_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {ChannelTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {setupI18n} from '@lingui/core';
import {describe, expect, test, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: {message: string}) => ({id: descriptor.message, message: descriptor.message}),
}));

vi.mock('@app/features/auth/state/Authentication', () => ({default: {}}));
vi.mock('@app/features/guild/state/Guilds', () => ({default: {}}));
vi.mock('@app/features/member/state/GuildMembers', () => ({default: {}}));
vi.mock('@app/features/user/state/Users', () => ({default: {}}));

vi.hoisted(() => {
	vi.stubEnv('BUILD_CHANNEL', 'development');
});

const i18n = setupI18n();
i18n.load('en-US', {});
i18n.activate('en-US');

function findSpecWith(specs: ReadonlyArray<PermissionSpec>, flag: bigint) {
	return specs.find((spec) => spec.permissions.some((perm) => perm.flag === flag));
}

describe('USE_SOUNDBOARD permission labels', () => {
	test('title descriptor is the soundboard title for both scopes', () => {
		expect(getPermissionTitleDescriptor(Permissions.USE_SOUNDBOARD)).toBe(USE_SOUNDBOARD_PERMISSION_DESCRIPTOR);
		expect(getPermissionTitleDescriptor(Permissions.USE_SOUNDBOARD, 'channel')).toBe(
			USE_SOUNDBOARD_PERMISSION_DESCRIPTOR,
		);
	});

	test('description descriptor depends on the scope', () => {
		expect(getPermissionDescriptionDescriptor(Permissions.USE_SOUNDBOARD, 'guild')).toBe(
			USE_SOUNDBOARD_GUILD_PERMISSION_DESCRIPTION_DESCRIPTOR,
		);
		expect(getPermissionDescriptionDescriptor(Permissions.USE_SOUNDBOARD, 'channel')).toBe(
			USE_SOUNDBOARD_CHANNEL_PERMISSION_DESCRIPTION_DESCRIPTOR,
		);
	});

	test('community spec lists it in Audio & video right after STREAM', () => {
		const spec = findSpecWith(generatePermissionSpec(i18n), Permissions.USE_SOUNDBOARD);
		expect(spec?.title).toBe('Audio & video');
		const flags = spec!.permissions.map((perm) => perm.flag);
		expect(flags.indexOf(Permissions.USE_SOUNDBOARD)).toBe(flags.indexOf(Permissions.STREAM) + 1);
		const entry = spec!.permissions.find((perm) => perm.flag === Permissions.USE_SOUNDBOARD);
		expect(entry?.title).toBe('Use soundboard');
	});

	test('channel spec lists it for voice channels and categories only', () => {
		for (const type of [ChannelTypes.GUILD_VOICE, ChannelTypes.GUILD_CATEGORY]) {
			const spec = findSpecWith(generateChannelPermissionSpecs(i18n, type), Permissions.USE_SOUNDBOARD);
			expect(spec?.title).toBe('Audio & video');
			const flags = spec!.permissions.map((perm) => perm.flag);
			expect(flags.indexOf(Permissions.USE_SOUNDBOARD)).toBe(flags.indexOf(Permissions.STREAM) + 1);
		}
		expect(
			findSpecWith(generateChannelPermissionSpecs(i18n, ChannelTypes.GUILD_TEXT), Permissions.USE_SOUNDBOARD),
		).toBe(undefined);
	});

	test('bot permission lists leave it out', () => {
		for (const options of [undefined, {threads: true}]) {
			const ids = getAllBotPermissions(i18n, options).map((perm) => perm.id);
			expect(ids).not.toContain('USE_SOUNDBOARD');
			expect(ids).toContain('STREAM');
		}
	});
});
