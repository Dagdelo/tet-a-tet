// SPDX-License-Identifier: AGPL-3.0-or-later

import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

const read = (path: string) => readFileSync(new URL(`../voice/${path}`, import.meta.url), 'utf8');

describe('voice panel button placement', () => {
	const callBar = read('components/VoiceControlBar.tsx');
	const panel = read('components/voice_connection_status/VoiceConnectionStatusInner.tsx');

	it('keeps the soundboard and watch party buttons out of the call bar', () => {
		expect(callBar).not.toMatch(/SoundboardButton|SoundboardVoicePanelButton/);
		expect(callBar).not.toMatch(/WatchPartyButton|WatchPartyVoicePanelButton/);
	});

	it('mounts each of them once in the sidebar voice panel, after the camera and screen share buttons', () => {
		expect(panel.match(/<SoundboardVoicePanelButton\b/g)).toHaveLength(1);
		expect(panel.match(/<WatchPartyVoicePanelButton\b/g)).toHaveLength(1);
		const order = ['<LocalParticipantControls', '<SoundboardVoicePanelButton', '<WatchPartyVoicePanelButton'].map((s) =>
			panel.indexOf(s),
		);
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(order.every((i) => i > 0)).toBe(true);
	});
});
