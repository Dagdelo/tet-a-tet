// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const LICENCES_DESCRIPTOR = msg({
	message: 'Licenses',
	comment: 'Link in the settings footer and title of the view that lists the app license and third-party licenses.',
});
export const LICENCES_APP_DESCRIPTOR = msg({
	message:
		'tetatet is a modified version of Fluxer. Both are free software under the GNU Affero General Public License, version 3 or later.',
	comment: 'First paragraph of the licenses view. Keep "tetatet", "Fluxer" and the license name as they are.',
});
export const LICENCES_APP_TEXT_DESCRIPTOR = msg({
	message: 'Full license text',
	comment: 'Expandable row in the licenses view that shows the full text of the AGPL-3.0.',
});
export const LICENCES_THIRD_PARTY_HEADING_DESCRIPTOR = msg({
	message: 'Third-party software',
	comment: 'Heading in the licenses view above the list of open source packages bundled in the app.',
});
export const LICENCES_THIRD_PARTY_BODY_DESCRIPTOR = msg({
	message: 'The app includes these packages. Each one keeps its own license. Select a package to read it.',
	comment: 'Text under the third-party software heading in the licenses view.',
});
export const LICENCES_BUNDLED_HEADING_DESCRIPTOR = msg({
	message: 'Fonts, artwork and other components',
	comment: 'Heading in the licenses view above fonts, emoji, artwork and WebAssembly modules bundled in the app.',
});
export const LICENCES_DESKTOP_HEADING_DESCRIPTOR = msg({
	message: 'Desktop app',
	comment: 'Heading in the licenses view, shown only in the desktop app.',
});
export const LICENCES_DESKTOP_BODY_DESCRIPTOR = msg({
	message:
		'The desktop app also includes Electron, under the MIT license, and Chromium, under BSD-3-Clause and other licenses. Their license texts are in LICENSE.electron.txt and LICENSES.chromium.html in the install folder.',
	comment: 'Text in the licenses view, desktop app only. Keep the file names as they are.',
});
export const LICENCES_NO_FILE_DESCRIPTOR = msg({
	message: 'This package ships no license file.',
	comment: 'Shown in the licenses view when an expanded package has no license file of its own.',
});
export const LICENCES_LOAD_ERROR_DESCRIPTOR = msg({
	message: 'Could not load the list of licenses.',
	comment: 'Error in the licenses view when the license list file cannot be loaded.',
});
