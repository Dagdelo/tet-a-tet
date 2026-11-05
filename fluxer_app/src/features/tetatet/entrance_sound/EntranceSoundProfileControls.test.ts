// SPDX-License-Identifier: AGPL-3.0-or-later

import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('entrance sound controls outside the call', () => {
	const popout = read('../../user/components/popouts/UserProfilePopout.tsx');

	it('renders the controls in the profile popout for another person, not for webhooks or yourself', () => {
		expect(popout).toMatch(
			/\{!isWebhook && !isCurrentUser && \(\s*<EntranceSoundProfileControls\s+userId=\{user\.id\}/,
		);
		expect(popout).toContain("from '@app/features/tetatet/entrance_sound/EntranceSoundProfileControls'");
	});

	it('backs mute, volume and "Use default" with the same actions as the right-click menu', () => {
		const controls = read('./EntranceSoundProfileControls.tsx');
		expect(controls).toContain('createEntranceSoundListenerActions(userId)');
		expect(controls).toContain('actions.setMuted(');
		expect(controls).toContain('onValueChange={actions.setVolume}');
		expect(controls).toContain('onClick={actions.useDefault}');
		expect(controls).toContain('disabled={view.usingDefault}');
		for (const file of [
			'../../ui/action_menu/items/VoiceParticipantMenuItems.tsx',
			'../../ui/action_menu/items/VoiceParticipantMenuData.tsx',
		]) {
			const menu = read(file);
			expect(menu).toContain('createEntranceSoundListenerActions(');
			expect(menu).toContain('ENTRANCE_SOUND_USE_DEFAULT_DESCRIPTOR');
		}
	});

	it('puts the master slider in the voice settings volume section', () => {
		const voiceTab = read('../../user/components/modals/tabs/UserVoiceTab.tsx');
		expect(voiceTab).toContain('<EntranceSoundMasterVolumeControl');
	});
});
