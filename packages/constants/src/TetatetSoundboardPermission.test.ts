// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ALL_PERMISSIONS,
	DEFAULT_PERMISSIONS,
	Permissions,
	PermissionsDescriptions,
} from '@fluxer/constants/src/ChannelConstants';
import {ThreadPermissionFlags} from '@fluxer/constants/src/ThreadPermissionUtils';
import {describe, expect, it} from 'vitest';

describe('soundboard permission', () => {
	it('uses a unique bit across channel and thread permissions', () => {
		expect(Permissions.USE_SOUNDBOARD).toBe(1n << 42n);
		for (const [name, value] of Object.entries(Permissions)) {
			if (name !== 'USE_SOUNDBOARD') expect(value).not.toBe(Permissions.USE_SOUNDBOARD);
		}
		for (const value of Object.values(ThreadPermissionFlags)) {
			expect(value).not.toBe(Permissions.USE_SOUNDBOARD);
		}
	});

	it('is included in default and all permissions and has a description', () => {
		expect(DEFAULT_PERMISSIONS & Permissions.USE_SOUNDBOARD).not.toBe(0n);
		expect(ALL_PERMISSIONS & Permissions.USE_SOUNDBOARD).not.toBe(0n);
		expect(PermissionsDescriptions.USE_SOUNDBOARD.length).toBeGreaterThan(0);
	});
});
