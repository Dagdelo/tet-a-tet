// SPDX-License-Identifier: AGPL-3.0-or-later

export interface SoundboardSettingsAccess {
	showSounds: boolean;
	canUpload: boolean;
	canToggleDefaults: boolean;
	showPolicy: boolean;
	canBlock: boolean;
	canReviewSuggestions: boolean;
}

export function getSoundboardSettingsAccess(p: {
	canCreate: boolean;
	canManage: boolean;
	canManageGuild: boolean;
}): SoundboardSettingsAccess {
	return {
		showSounds: p.canCreate || p.canManage || p.canManageGuild,
		canUpload: p.canCreate,
		canToggleDefaults: p.canManage,
		showPolicy: p.canManageGuild,
		canBlock: p.canManage,
		canReviewSuggestions: p.canCreate,
	};
}

export function canEditGuildSound(p: {
	canCreate: boolean;
	canManage: boolean;
	currentUserId: string | null;
	creatorId: string;
}): boolean {
	if (p.canManage) return true;
	return p.canCreate && p.currentUserId !== null && p.currentUserId === p.creatorId;
}
