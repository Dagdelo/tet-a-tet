// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const flag = vi.hoisted(() => ({enabled: true}));
vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: {message: string}) => ({id: descriptor.message, message: descriptor.message}),
}));

vi.mock('@app/features/user/components/settings_utils/section_registry/SharedDescriptors', () => ({
	EXPRESSIONS_DESCRIPTOR: {id: 'Expressions', message: 'Expressions'},
	INTEGRATIONS_DESCRIPTOR: {id: 'Integrations', message: 'Integrations'},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardFlag', () => ({
	isSoundboardEnabled: () => flag.enabled,
}));
vi.mock('@app/features/tetatet/soundboard/settings/SoundboardSettingsTab', () => ({
	default: function SoundboardSettingsTabStub() {
		return null;
	},
}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildAuditLogTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildBansTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildDiscoveryTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildEmojiTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildInvitesTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildModerationTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildRolesTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildStickersTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildVanityURLTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/GuildWebhooksTab', () => ({default: () => null}));
vi.mock('@app/features/guild/components/modals/guild_tabs/guild_overview_tab', () => ({default: () => null}));

import SoundboardSettingsTab from '@app/features/tetatet/soundboard/settings/SoundboardSettingsTab';
import {isTetatetGuildSettingsTabEnabled} from '@app/features/tetatet/soundboard/settings/SoundboardSettingsTabRegistration';
import {getGuildSettingsTabs} from '@app/features/user/components/settings_utils/GuildSettingsConstants';
import {getGuildSettingsTabComponent} from '@app/features/user/components/settings_utils/GuildSettingsTabComponents';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {setupI18n} from '@lingui/core';

const i18n = setupI18n({locale: 'en', messages: {en: {}}});

describe('soundboard settings tab registration', () => {
	beforeEach(() => {
		flag.enabled = true;
	});

	it('lists the tab right after stickers with the three permissions when the flag is on', () => {
		const tabs = getGuildSettingsTabs(i18n);
		const types = tabs.map((tab) => tab.type);
		const index = types.indexOf('soundboard');
		expect(index).toBeGreaterThan(-1);
		expect(types[index - 1]).toBe('stickers');
		const tab = tabs[index]!;
		expect(tab.category).toBe('expressions');
		expect(tab.permission).toEqual([
			Permissions.CREATE_EXPRESSIONS,
			Permissions.MANAGE_EXPRESSIONS,
			Permissions.MANAGE_GUILD,
		]);
	});

	it('leaves the tab out when the flag is off', () => {
		flag.enabled = false;
		const types = getGuildSettingsTabs(i18n).map((tab) => tab.type);
		expect(types).not.toContain('soundboard');
		expect(types).toContain('stickers');
	});

	it('only gates the soundboard tab', () => {
		flag.enabled = false;
		expect(isTetatetGuildSettingsTabEnabled('soundboard')).toBe(false);
		expect(isTetatetGuildSettingsTabEnabled('emoji')).toBe(true);
	});

	it('maps the soundboard tab to its component', () => {
		expect(getGuildSettingsTabComponent('soundboard')).toBe(SoundboardSettingsTab);
	});
});
