// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const ENTRANCE_SOUNDS_VOLUME_DESCRIPTOR = msg({
	message: 'Entrance sounds',
	comment: 'Label of the voice settings slider that sets the volume of every entrance sound the user hears.',
});
export const ENTRANCE_SOUNDS_VOLUME_HINT_DESCRIPTOR = msg({
	message: 'Scales every entrance sound you hear. A volume you set for one person replaces this value for them.',
	comment: 'Help text under the entrance sounds volume slider in voice settings.',
});
export const ENTRANCE_SOUND_PROFILE_HEADING_DESCRIPTOR = msg({
	message: 'Entrance sound',
	comment: 'Heading of the entrance sound controls for one person in their profile popout.',
});
export const ENTRANCE_SOUND_MUTE_DESCRIPTOR = msg({
	message: 'Mute entrance sound',
	comment: "Checkbox label. Locally silences one person's entrance sound, only for the current user.",
});
export const ENTRANCE_SOUND_PERSON_VOLUME_DESCRIPTOR = msg({
	message: 'Entrance sound volume',
	comment: "Slider label for the playback volume of one person's entrance sound, locally only.",
});
export const ENTRANCE_SOUND_USE_DEFAULT_DESCRIPTOR = msg({
	message: 'Use default',
	comment:
		'Button and menu item that removes the volume set for one person, so their entrance sound follows the entrance sounds volume from voice settings.',
});
export const ENTRANCE_SOUND_FOLLOWS_DEFAULT_DESCRIPTOR = msg({
	message: 'Following the default volume ({volume})',
	comment:
		'Shown when no volume is set for a person. {volume} is a percentage such as 100%, taken from the entrance sounds volume in voice settings.',
});
export const ENTRANCE_SOUND_GAIN_DESCRIPTOR = msg({
	message: 'Gain',
	comment: 'Label of the slider in the entrance sound trimmer that raises or lowers the loudness of the saved sound.',
});
export const ENTRANCE_SOUND_GAIN_ARIA_DESCRIPTOR = msg({
	message: 'Entrance sound gain in decibels',
	comment: 'Accessible label of the gain slider in the entrance sound trimmer.',
});
export const ENTRANCE_SOUND_GAIN_HINT_DESCRIPTOR = msg({
	message: 'Applied to the saved sound, so everyone hears it at this level. Peaks stay under -1 dBFS.',
	comment: 'Help text under the gain slider in the entrance sound trimmer.',
});
