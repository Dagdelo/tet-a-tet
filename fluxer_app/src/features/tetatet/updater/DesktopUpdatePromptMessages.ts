// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const PROMPT_TITLE_DESCRIPTOR = msg({
	message: 'A new version of {productName} is ready',
	comment:
		'Title of the small card that appears in the desktop app when an update is available. productName is the app name.',
});
export const PROMPT_VERSION_DESCRIPTOR = msg({
	message: 'Version {version} is available.',
	comment:
		'Line under the title of the desktop update card, shown only when the new version number is known. version is a number such as 1.4.0.',
});
export const UPDATE_NOW_DESCRIPTOR = msg({
	message: 'Update now',
	comment:
		'Button on the desktop update card. Starts the update, then the app closes and reopens, or reloads, when it finishes.',
});
export const LATER_DESCRIPTOR = msg({
	message: 'Later',
	comment: 'Button on the desktop update card. Hides the card for 24 hours.',
});
export const WHATS_NEW_DESCRIPTOR = msg({
	message: "What's new",
	comment: 'Button on the desktop update card. Opens the changelog on the website in the default browser.',
});
