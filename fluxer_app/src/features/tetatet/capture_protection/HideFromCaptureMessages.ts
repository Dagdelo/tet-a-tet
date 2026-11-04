// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const LABEL = msg({
	message: 'Hide tetatet from screen capture',
	comment: 'Label for the screen capture protection setting.',
});
export const DESCRIPTION = msg({
	message:
		"Best effort. OBS, Discord and browser screen sharing on this computer won't see tetatet windows, and your own screen shares leave them out too. It can't stop a phone camera or every capture tool.",
	comment: 'Explains the limits of screen capture protection.',
});
export const MAC_NOTE = msg({
	message: 'On macOS 15 and later, apps that use ScreenCaptureKit can still capture tetatet.',
	comment: 'Warning about screen capture protection on macOS.',
});
export const FORCED = msg({
	message: 'On while another tetatet feature needs it.',
	comment: 'Shown when another feature requires screen capture protection.',
});
