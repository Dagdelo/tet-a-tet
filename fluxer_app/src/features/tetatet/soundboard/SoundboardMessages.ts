// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const SOUNDBOARD_TITLE_DESCRIPTOR = msg({
	message: 'Soundboard',
	comment:
		'Voice call button tooltip and picker title for the soundboard that plays short sounds for everyone in the call.',
});
export const SOUNDBOARD_YOUR_SOUNDS_DESCRIPTOR = msg({
	message: 'Your sounds',
	comment: 'Soundboard picker section heading for the sounds the user added themselves.',
});
export const SOUNDBOARD_ADD_SOUND_DESCRIPTOR = msg({
	message: 'Add sound',
	comment: 'Soundboard picker button that opens the editor to add a new personal sound.',
});
export const SOUNDBOARD_EMPTY_DESCRIPTOR = msg({
	message: 'You have no sounds yet. Add one to play it in this call.',
	comment: 'Soundboard picker empty state shown when the user has not added any sound yet.',
});
export const SOUNDBOARD_RENAME_DESCRIPTOR = msg({
	message: 'Rename',
	comment: 'Soundboard sound menu item that changes the name of a personal sound.',
});
export const SOUNDBOARD_DELETE_DESCRIPTOR = msg({
	message: 'Delete',
	comment: 'Soundboard sound menu item and confirm button that deletes a personal sound.',
});
export const SOUNDBOARD_DELETE_CONFIRM_DESCRIPTOR = msg({
	message: 'Delete {name}?',
	comment: 'Soundboard confirmation title before deleting a personal sound. {name} is the name of the sound.',
});
export const SOUNDBOARD_PREVIEW_DESCRIPTOR = msg({
	message: 'Preview',
	comment: 'Soundboard editor button that plays the sound locally, before saving, so only the user hears it.',
});
export const SOUNDBOARD_NEW_SOUND_DESCRIPTOR = msg({
	message: 'New sound',
	comment: 'Soundboard editor title when adding a new personal sound.',
});
export const SOUNDBOARD_CHOOSE_FILE_DESCRIPTOR = msg({
	message: 'Choose an audio file',
	comment: 'Soundboard editor button that opens the file picker to choose the audio file to trim.',
});
export const SOUNDBOARD_NAME_DESCRIPTOR = msg({
	message: 'Name',
	comment: 'Soundboard editor label for the field with the name of the sound.',
});
export const SOUNDBOARD_EMOJI_DESCRIPTOR = msg({
	message: 'Emoji (optional)',
	comment: 'Soundboard editor label for the optional emoji shown next to the name of the sound.',
});
export const SOUNDBOARD_VOLUME_DESCRIPTOR = msg({
	message: 'Volume',
	comment: 'Soundboard editor label for the slider that sets the gain of the sound before it is saved.',
});
export const SOUNDBOARD_TRIM_HINT_DESCRIPTOR = msg({
	message: 'Drag the edges to pick up to 5.2 seconds.',
	comment: 'Soundboard editor hint under the waveform. The sound can be at most 5.2 seconds long.',
});
export const SOUNDBOARD_SAVE_DESCRIPTOR = msg({
	message: 'Save',
	comment: 'Soundboard editor button that uploads and saves the sound.',
});
export const SOUNDBOARD_SAVING_DESCRIPTOR = msg({
	message: 'Saving…',
	comment: 'Soundboard editor label of the save button while the sound uploads.',
});
export const SOUNDBOARD_FILE_UNREADABLE_DESCRIPTOR = msg({
	message: 'This file could not be read. Try another audio file.',
	comment: 'Soundboard editor error when the chosen file cannot be decoded as audio.',
});
export const SOUNDBOARD_DURATION_RANGE_DESCRIPTOR = msg({
	message: 'Pick between 0.1 and 5.2 seconds.',
	comment:
		'Soundboard editor error when the selected part of the audio is shorter than 0.1 seconds or longer than 5.2 seconds.',
});
export const SOUNDBOARD_JOIN_CALL_DESCRIPTOR = msg({
	message: 'Join the call on this device to play sounds.',
	comment:
		'Soundboard tooltip or error shown when the user is in the call on another device and cannot play sounds here.',
});
export const SOUNDBOARD_DEAFENED_DESCRIPTOR = msg({
	message: 'Turn off deafen to play sounds.',
	comment: 'Soundboard tooltip or error shown when the user is deafened and cannot play sounds.',
});
export const SOUNDBOARD_RATE_LIMITED_DESCRIPTOR = msg({
	message: 'Too many sounds. Try again in a few seconds.',
	comment: 'Soundboard error toast when the user plays sounds faster than the rate limit allows.',
});
export const SOUNDBOARD_PLAY_FAILED_DESCRIPTOR = msg({
	message: 'The sound could not be played.',
	comment: 'Soundboard error toast when playing a sound fails for a reason other than the rate limit.',
});
export const SOUNDBOARD_MAX_SOUNDS_DESCRIPTOR = msg({
	message: 'You have 100 sounds. Delete one to add another.',
	comment: 'Soundboard editor error when the user already has the maximum of 100 personal sounds.',
});
export const SOUNDBOARD_SAVE_FAILED_DESCRIPTOR = msg({
	message: 'The sound could not be saved.',
	comment: 'Soundboard editor error toast when uploading or renaming a sound fails.',
});
export const SOUNDBOARD_PLAYED_TOAST_DESCRIPTOR = msg({
	message: '{name} played a sound',
	comment: 'Toast shown when someone in the call plays a soundboard sound. {name} is the display name of the person.',
});
export const SOUNDBOARD_CLICK_TO_HEAR_DESCRIPTOR = msg({
	message: 'Click anywhere to hear soundboard sounds.',
	comment:
		'Toast shown when the browser blocked audio until the user interacts with the page, so a soundboard sound is waiting.',
});
export const USE_SOUNDBOARD_PERMISSION_DESCRIPTOR = msg({
	message: 'Use soundboard',
	comment: 'Permission name: allows playing soundboard sounds in voice channels.',
});
export const USE_SOUNDBOARD_GUILD_PERMISSION_DESCRIPTION_DESCRIPTOR = msg({
	message:
		'Play soundboard sounds in voice channels. Members without this permission still hear sounds that others play.',
	comment:
		'Permission description in the role/permission editor for the Use Soundboard permission at community scope. Members without it can still listen.',
});
export const USE_SOUNDBOARD_CHANNEL_PERMISSION_DESCRIPTION_DESCRIPTOR = msg({
	message:
		'Play soundboard sounds in this voice channel. Members without this permission still hear sounds that others play.',
	comment:
		'Permission description in the channel-scoped permissions editor for the Use Soundboard permission. "This voice channel" refers to the channel currently being edited.',
});
export const SOUNDBOARD_MISSING_PERMISSION_DESCRIPTOR = msg({
	message: "You don't have permission to play sounds in this channel.",
	comment: 'Soundboard error toast when the user lacks the Use Soundboard or Speak permission in the voice channel.',
});
export const SOUNDBOARD_MUTED_DESCRIPTOR = msg({
	message: "You can't play sounds while a moderator has muted you.",
	comment: 'Soundboard error toast when a moderator has server-muted the user in the voice channel.',
});
export const SOUNDBOARD_TIMED_OUT_DESCRIPTOR = msg({
	message: "You can't play sounds while you're timed out.",
	comment:
		'Soundboard error toast when the user is timed out in the community. "Timed out" is the state set by the "Time out members" permission, so match the wording used for that name.',
});
export const SOUNDBOARD_PERSONAL_DISABLED_DESCRIPTOR = msg({
	message: 'This community has turned off personal sounds.',
	comment:
		'Soundboard error toast when a community administrator disabled playing personal sounds in its voice channels.',
});
