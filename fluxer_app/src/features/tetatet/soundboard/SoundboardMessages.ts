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
export const SOUNDBOARD_FILE_NOT_AUDIO_DESCRIPTOR = msg({
	message: 'This is not a supported audio file. Choose a WAV, MP3, OGG, FLAC, M4A or WebM file.',
	comment:
		'Soundboard editor error when the chosen or dropped file does not look like audio, judged by its content and not its name.',
});
export const SOUNDBOARD_FILE_TOO_LARGE_DESCRIPTOR = msg({
	message: 'This file is too large. Choose an audio file of {maxSize} or less.',
	comment:
		'Soundboard editor error when the chosen audio file is over the size limit. {maxSize} is the formatted size limit, for example 10 MB.',
});
export const SOUNDBOARD_FILE_EMPTY_DESCRIPTOR = msg({
	message: 'This file has no audio in it. Choose another file.',
	comment: 'Soundboard editor error when the chosen file is empty or decodes to zero length.',
});
export const SOUNDBOARD_FILE_SILENT_DESCRIPTOR = msg({
	message: 'This file is silent. Choose a file with sound in it.',
	comment: 'Soundboard editor error when the chosen audio file contains only silence.',
});
export const SOUNDBOARD_LIMITS_HINT_DESCRIPTOR = msg({
	message: 'Audio files up to {maxSize}. Sounds must be between {minSeconds} and {maxSeconds} seconds long.',
	comment:
		'Soundboard editor help text listing the limits. {maxSize} is the formatted file size limit, for example 10 MB. {minSeconds} and {maxSeconds} are the shortest and longest sound length in seconds.',
});
export const SOUNDBOARD_DROP_HINT_DESCRIPTOR = msg({
	message: 'Drop an audio file here',
	comment:
		'Soundboard editor drop area text shown before a file is chosen. A file dragged from the computer can be dropped on it.',
});
export const SOUNDBOARD_DROP_ACTIVE_DESCRIPTOR = msg({
	message: 'Release to use this file',
	comment: 'Soundboard editor drop area text shown while a file is being dragged over the editor.',
});
export const SOUNDBOARD_PICK_EMOJI_DESCRIPTOR = msg({
	message: 'Pick an emoji',
	comment: 'Accessible label of the soundboard editor button that opens the emoji picker for the sound.',
});
export const SOUNDBOARD_CLEAR_EMOJI_DESCRIPTOR = msg({
	message: 'Clear emoji',
	comment: 'Soundboard editor button that removes the emoji chosen for the sound.',
});
export const SOUNDBOARD_STOP_PREVIEW_DESCRIPTOR = msg({
	message: 'Stop',
	comment: 'Soundboard editor button that stops the preview of the sound while it is playing.',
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
export const SOUNDBOARD_SETTINGS_TAB_DESCRIPTOR = msg({
	message: 'Soundboard',
	context: 'community-settings-tab',
	comment:
		"Community settings tab for managing the sounds members can play in the community's voice channels and the soundboard rules.",
});
export const SOUNDBOARD_COMMUNITY_SOUNDS_DESCRIPTOR = msg({
	message: 'Community sounds',
	comment:
		'Heading in the community soundboard settings for the list of sounds that belong to the community, not to one member.',
});
export const SOUNDBOARD_COMMUNITY_SOUNDS_COUNT_DESCRIPTOR = msg({
	message: '{count} of {max} sounds',
	comment:
		'Counter in the community soundboard settings. {count} is how many sounds the community has and {max} is the most it can have.',
});
export const SOUNDBOARD_DEFAULT_SOUNDS_COUNT_DESCRIPTOR = msg({
	message: '{count} of {max} default sounds',
	comment:
		'Counter in the community soundboard settings. {count} is how many sounds are marked as default and {max} is the most that can be.',
});
export const SOUNDBOARD_UPLOAD_SOUND_DESCRIPTOR = msg({
	message: 'Upload sound',
	comment: 'Button in the community soundboard settings that opens the editor to add a sound to the community.',
});
export const SOUNDBOARD_DEFAULT_BADGE_DESCRIPTOR = msg({
	message: 'Default',
	comment: 'Small badge next to a community sound that is marked as a default sound.',
});
export const SOUNDBOARD_MAKE_DEFAULT_DESCRIPTOR = msg({
	message: 'Make default',
	comment: 'Button or menu item in the community soundboard settings that marks a sound as a default sound.',
});
export const SOUNDBOARD_REMOVE_FROM_DEFAULTS_DESCRIPTOR = msg({
	message: 'Remove from defaults',
	comment:
		'Button or menu item in the community soundboard settings that stops a sound from being a default sound. The sound stays in the community.',
});
export const SOUNDBOARD_DEFAULTS_EXPLANATION_DESCRIPTOR = msg({
	message: "Default sounds show up for every member in this community's voice channels.",
	comment: 'Help text in the community soundboard settings that explains what a default sound is.',
});
export const SOUNDBOARD_COMMUNITY_EMPTY_DESCRIPTOR = msg({
	message: 'No community sounds yet.',
	comment: 'Empty state in the community soundboard settings when the community has no sounds.',
});
export const SOUNDBOARD_UPLOADED_BY_DESCRIPTOR = msg({
	message: 'Uploaded by {name}',
	comment:
		'Caption under a community sound in the soundboard settings. {name} is the display name of the member who uploaded it.',
});
export const SOUNDBOARD_POLICY_HEADING_DESCRIPTOR = msg({
	message: 'Soundboard settings',
	comment:
		"Heading in the community soundboard settings for the rules that apply to everyone who plays sounds in the community's voice channels.",
});
export const SOUNDBOARD_POLICY_COOLDOWN_LABEL_DESCRIPTOR = msg({
	message: 'Cooldown per member (seconds)',
	comment: 'Label of the number field that sets how many seconds a member must wait between two sounds they play.',
});
export const SOUNDBOARD_POLICY_COOLDOWN_HINT_DESCRIPTOR = msg({
	message: 'From 0 to 60. 0 turns the cooldown off.',
	comment: 'Hint under the cooldown field. The value is in seconds. 0 means members can play sounds back to back.',
});
export const SOUNDBOARD_POLICY_CHANNEL_LIMIT_LABEL_DESCRIPTOR = msg({
	message: 'Plays per minute in a channel',
	comment:
		'Label of the number field that sets how many sounds all members together can play in one voice channel each minute.',
});
export const SOUNDBOARD_POLICY_CHANNEL_LIMIT_HINT_DESCRIPTOR = msg({
	message: 'From 1 to 30.',
	comment: 'Hint under the plays-per-minute field. It gives the lowest and highest value allowed.',
});
export const SOUNDBOARD_POLICY_ALLOW_PERSONAL_LABEL_DESCRIPTOR = msg({
	message: 'Allow personal sounds',
	comment:
		"Label of the switch that lets members play sounds from their own library in the community's voice channels.",
});
export const SOUNDBOARD_POLICY_ALLOW_PERSONAL_HINT_DESCRIPTOR = msg({
	message: "Members can play sounds from their own library in this community's voice channels.",
	comment: 'Hint under the allow-personal-sounds switch.',
});
export const SOUNDBOARD_POLICY_SAVE_DESCRIPTOR = msg({
	message: 'Save changes',
	comment: 'Button in the community soundboard settings that saves the cooldown, the channel limit and the switches.',
});
export const SOUNDBOARD_POLICY_SAVED_DESCRIPTOR = msg({
	message: 'Settings saved.',
	comment: 'Toast shown after the community soundboard settings were saved.',
});
export const SOUNDBOARD_POLICY_SAVE_FAILED_DESCRIPTOR = msg({
	message: 'The settings could not be saved.',
	comment:
		'Error toast when saving the community soundboard settings fails for a reason other than another admin saving at the same time.',
});
export const SOUNDBOARD_POLICY_BUSY_DESCRIPTOR = msg({
	message: 'Someone else is changing these settings. Try again.',
	comment:
		'Error toast when saving the community soundboard settings fails because another person is saving them at the same moment.',
});
export const SOUNDBOARD_COMMUNITY_LOAD_FAILED_DESCRIPTOR = msg({
	message: 'The sounds could not be loaded.',
	comment: 'Error shown in the community soundboard settings when the list of community sounds cannot be loaded.',
});
export const SOUNDBOARD_COMMUNITY_MAX_SOUNDS_DESCRIPTOR = msg({
	message: 'This community has 100 sounds. Delete one to add another.',
	comment: 'Soundboard editor error when the community already has the maximum of 100 sounds.',
});
export const SOUNDBOARD_COMMUNITY_MAX_DEFAULTS_DESCRIPTOR = msg({
	message: 'This community has 16 default sounds. Remove one from the defaults first.',
	comment:
		'Error toast when marking a sound as default fails because the community already has the maximum of 16 default sounds.',
});
export const SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR = msg({
	message: "You don't have permission to do that in this community.",
	comment:
		'Error toast when the user lacks the permission to add, change or delete community sounds or to change the soundboard settings.',
});
export const SOUNDBOARD_SOUND_BUSY_DESCRIPTOR = msg({
	message: 'This sound is being changed. Try again in a moment.',
	comment: 'Error toast when a sound cannot be changed because someone else is changing it at the same moment.',
});
export const SOUNDBOARD_DEFAULT_SOUNDS_SECTION_DESCRIPTOR = msg({
	message: 'Default sounds',
	comment: 'Soundboard picker section heading for the sounds the community marked as default.',
});
export const SOUNDBOARD_AUDIT_SOUND_ADDED_DESCRIPTOR = msg({
	message: 'Sound added',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where a soundboard sound was added to the community. Word it as a short label like "Emoji created".',
});
export const SOUNDBOARD_AUDIT_SOUND_UPDATED_DESCRIPTOR = msg({
	message: 'Sound updated',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where a soundboard sound was renamed, got a new emoji or was made or unmade a default sound.',
});
export const SOUNDBOARD_AUDIT_SOUND_DELETED_DESCRIPTOR = msg({
	message: 'Sound deleted',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where a soundboard sound was deleted from the community.',
});
export const SOUNDBOARD_AUDIT_SETTINGS_UPDATED_DESCRIPTOR = msg({
	message: 'Soundboard settings updated',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where the community soundboard rules, such as the cooldown, were changed.',
});
export const SOUNDBOARD_AUDIT_SOUND_BLOCKED_DESCRIPTOR = msg({
	message: 'Sound blocked',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where a soundboard sound from another community was blocked in this community.',
});
export const SOUNDBOARD_AUDIT_SOUND_UNBLOCKED_DESCRIPTOR = msg({
	message: 'Sound unblocked',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where a blocked soundboard sound was allowed again in this community.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_APPROVED_DESCRIPTOR = msg({
	message: 'Sound suggestion approved',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where a suggested soundboard sound was approved and added to the community.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_REJECTED_DESCRIPTOR = msg({
	message: 'Sound suggestion rejected',
	comment:
		'Option in the activity log "Filter by action" dropdown. It shows only entries where a suggested soundboard sound was rejected.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_APPROVE_SUMMARY = msg({
	message: '{actor} approved the suggested sound {sound}',
	comment:
		'Activity log summary for a suggested soundboard sound that was approved and added to the community. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_APPROVE_UNNAMED_SUMMARY = msg({
	message: '{actor} approved a suggested sound',
	comment:
		'Activity log summary for a suggested soundboard sound that was approved when its name was not recorded. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_REJECT_SUMMARY = msg({
	message: '{actor} rejected the suggested sound {sound}',
	comment:
		'Activity log summary for a suggested soundboard sound that was rejected. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_REJECT_UNNAMED_SUMMARY = msg({
	message: '{actor} rejected a suggested sound',
	comment:
		'Activity log summary for a suggested soundboard sound that was rejected when its name was not recorded. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_CREATE_SUMMARY = msg({
	message: '{actor} added the sound {sound}',
	comment:
		'Activity log summary for a soundboard sound that was added to the community. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold.',
});
export const SOUNDBOARD_AUDIT_CREATE_UNNAMED_SUMMARY = msg({
	message: '{actor} added a sound',
	comment:
		'Activity log summary for a soundboard sound that was added to the community when its name was not recorded. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_UPDATE_SUMMARY = msg({
	message: '{actor} updated the sound {sound}',
	comment:
		'Activity log summary for a soundboard sound that was edited. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold.',
});
export const SOUNDBOARD_AUDIT_UPDATE_UNNAMED_SUMMARY = msg({
	message: '{actor} updated a sound',
	comment:
		'Activity log summary for a soundboard sound that was edited when its name was not recorded. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_DELETE_SUMMARY = msg({
	message: '{actor} deleted the sound {sound}',
	comment:
		'Activity log summary for a soundboard sound that was deleted from the community. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold.',
});
export const SOUNDBOARD_AUDIT_DELETE_UNNAMED_SUMMARY = msg({
	message: '{actor} deleted a sound',
	comment:
		'Activity log summary for a soundboard sound that was deleted when its name was not recorded. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_POLICY_SUMMARY = msg({
	message: '{actor} updated the soundboard settings',
	comment:
		'Activity log summary for a change to the community soundboard rules, such as the cooldown. The changed values are listed in the lines under it. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_BLOCK_SUMMARY = msg({
	message: '{actor} blocked the sound {sound} in this community',
	comment:
		'Activity log summary for a soundboard sound from another community that was blocked here. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold.',
});
export const SOUNDBOARD_AUDIT_BLOCK_UNNAMED_SUMMARY = msg({
	message: '{actor} blocked a sound in this community',
	comment:
		'Activity log summary for a soundboard sound from another community that was blocked here, when its name was not recorded. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_UNBLOCK_SUMMARY = msg({
	message: '{actor} unblocked the sound {sound}',
	comment:
		'Activity log summary for a blocked soundboard sound that was allowed again. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold.',
});
export const SOUNDBOARD_AUDIT_UNBLOCK_UNNAMED_SUMMARY = msg({
	message: '{actor} unblocked a sound',
	comment:
		'Activity log summary for a blocked soundboard sound that was allowed again, when its name was not recorded. {actor} is the member who did it, shown as a clickable user chip, or the word System.',
});
export const SOUNDBOARD_AUDIT_RENAMED_ROW = msg({
	message: 'Renamed from {oldName} to {newName}',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. {oldName} is the previous sound name and {newName} is the new one, both shown in bold.',
});
export const SOUNDBOARD_AUDIT_EMOJI_SET_ROW = msg({
	message: 'Emoji set to {emoji}',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. {emoji} is the emoji now shown next to the sound name.',
});
export const SOUNDBOARD_AUDIT_EMOJI_REMOVED_ROW = msg({
	message: 'Emoji removed',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. The sound no longer has an emoji.',
});
export const SOUNDBOARD_AUDIT_MADE_DEFAULT_ROW = msg({
	message: 'Made a default sound',
	comment:
		"Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. Default sounds show up for every member in the community's voice channels.",
});
export const SOUNDBOARD_AUDIT_REMOVED_DEFAULT_ROW = msg({
	message: 'Removed from the default sounds',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. The sound stays in the community but is no longer a default sound.',
});
export const SOUNDBOARD_AUDIT_UPLOADER_ROW = msg({
	message: 'Uploaded by {user}',
	comment:
		'Activity log detail line under a deleted soundboard sound, shown only when someone other than the person who deleted it had uploaded it. {user} is the user who uploaded the sound, shown as a clickable user chip.',
});
export const SOUNDBOARD_AUDIT_COOLDOWN_ROW = msg({
	message: 'Cooldown changed from {oldValue} s to {newValue} s',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. The cooldown is the wait between two sounds played by the same member. {oldValue} and {newValue} are numbers of seconds. The s is the unit symbol for seconds.',
});
export const SOUNDBOARD_AUDIT_CHANNEL_LIMIT_ROW = msg({
	message: 'Channel limit changed from {oldValue} to {newValue} plays a minute',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. The channel limit is how many sounds can be played in one voice channel each minute. {oldValue} and {newValue} are numbers.',
});
export const SOUNDBOARD_AUDIT_PERSONAL_ON_ROW = msg({
	message: 'Personal sounds turned on',
	comment:
		"Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. Members can now play sounds from their own library in the community's voice channels.",
});
export const SOUNDBOARD_AUDIT_PERSONAL_OFF_ROW = msg({
	message: 'Personal sounds turned off',
	comment:
		"Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. Members can no longer play sounds from their own library in the community's voice channels.",
});
export const SOUNDBOARD_AUDIT_EXTERNAL_ON_ROW = msg({
	message: 'Sounds from other communities turned on',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. Members can now play sounds that other communities shared with them.',
});
export const SOUNDBOARD_AUDIT_EXTERNAL_OFF_ROW = msg({
	message: 'Sounds from other communities turned off',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. Members can no longer play sounds that other communities shared with them.',
});
export const SOUNDBOARD_PINNED_DESCRIPTOR = msg({
	message: 'Pinned',
	comment:
		'Soundboard picker section heading for the sounds the user pinned to the top. Pinned means kept in a fixed slot, not stuck with a pin.',
});
export const SOUNDBOARD_TRENDING_DESCRIPTOR = msg({
	message: 'Trending',
	comment: 'Soundboard picker section heading for the sounds played most in this community over the last week.',
});
export const SOUNDBOARD_FAVORITES_DESCRIPTOR = msg({
	message: 'Favorites',
	comment: 'Soundboard picker section heading for the sounds from communities that the user marked as favorites.',
});
export const SOUNDBOARD_ADD_TO_FAVORITES_DESCRIPTOR = msg({
	message: 'Add to favorites',
	comment: "Soundboard sound menu item that adds a sound to the user's favorites.",
});
export const SOUNDBOARD_REMOVE_FROM_FAVORITES_DESCRIPTOR = msg({
	message: 'Remove from favorites',
	comment: "Soundboard sound menu item that removes a sound from the user's favorites.",
});
export const SOUNDBOARD_PIN_DESCRIPTOR = msg({
	message: 'Pin',
	comment:
		'Soundboard sound menu item that pins a sound to a fixed slot at the top of the picker. It is an action verb.',
});
export const SOUNDBOARD_UNPIN_DESCRIPTOR = msg({
	message: 'Unpin',
	comment: 'Soundboard sound menu item that releases a pinned sound from its slot. It is an action verb.',
});
export const SOUNDBOARD_MOVE_LEFT_DESCRIPTOR = msg({
	message: 'Move left',
	comment: 'Soundboard menu item that moves a pinned sound one slot to the left.',
});
export const SOUNDBOARD_MOVE_RIGHT_DESCRIPTOR = msg({
	message: 'Move right',
	comment: 'Soundboard menu item that moves a pinned sound one slot to the right.',
});
export const SOUNDBOARD_MUTE_SOUND_FOR_ME_DESCRIPTOR = msg({
	message: 'Mute this sound for me',
	comment: 'Soundboard sound menu item. The listener stops hearing this one sound, and nobody else is affected.',
});
export const SOUNDBOARD_UNMUTE_SOUND_DESCRIPTOR = msg({
	message: 'Unmute this sound',
	comment: 'Soundboard sound menu item that lets the listener hear a previously muted sound again.',
});
export const SOUNDBOARD_USER_VOLUME_DESCRIPTOR = msg({
	message: 'Soundboard volume',
	comment:
		'Label of the slider in the soundboard picker that sets how loud played sounds are for the user. It ranges from 0 to 200 percent.',
});
export const SOUNDBOARD_FAVORITES_FULL_ERROR_DESCRIPTOR = msg({
	message: 'You have 100 favorites. Remove one to add another.',
	comment:
		'Error shown in the soundboard picker when the user tries to favorite a sound while at the limit of 100 favorites.',
});
export const SOUNDBOARD_PINS_FULL_ERROR_DESCRIPTOR = msg({
	message: 'All 10 pins are in use. Unpin a sound first.',
	comment:
		'Error shown in the soundboard picker when the user tries to pin a sound while all 10 pin slots are taken. Pinned means kept in a fixed slot.',
});
export const SOUNDBOARD_PIN_NOT_ALLOWED_ERROR_DESCRIPTOR = msg({
	message: "This sound can't be pinned here.",
	comment:
		'Error shown in the soundboard picker when a sound cannot be pinned, for example because it cannot be played in this place. Pinned means kept in a fixed slot.',
});
export const SOUNDBOARD_USER_SETTINGS_SAVE_ERROR_DESCRIPTOR = msg({
	message: 'Your soundboard settings could not be saved.',
	comment: 'Error shown in the soundboard picker when saving favorites, pins or volume fails.',
});
export const SOUNDBOARD_EXTERNAL_NOT_ALLOWED_ERROR_DESCRIPTOR = msg({
	message: "This community doesn't allow sounds from other communities.",
	comment:
		'Error shown when the user plays a sound from another community in a voice channel of a community that turned that off.',
});
export const SOUNDBOARD_SOUND_BLOCKED_ERROR_DESCRIPTOR = msg({
	message: 'This sound is blocked in this community.',
	comment: 'Error shown when the user plays a sound that moderators of this community blocked.',
});
export const SOUNDBOARD_ALLOW_EXTERNAL_LABEL_DESCRIPTOR = msg({
	message: 'Allow sounds from other communities',
	comment:
		'Label of the toggle in the community soundboard settings that lets members play their favorite sounds from other communities.',
});
export const SOUNDBOARD_ALLOW_EXTERNAL_DESCRIPTION_DESCRIPTOR = msg({
	message: "Members can play their favorites from other communities they belong to in this community's voice channels.",
	comment:
		'Description under the toggle that allows sounds from other communities, in the community soundboard settings.',
});
export const SOUNDBOARD_BLOCKS_TITLE_DESCRIPTOR = msg({
	message: 'Blocked sounds',
	comment: 'Heading of the community soundboard settings section that lists sounds blocked in this community.',
});
export const SOUNDBOARD_BLOCKS_DESCRIPTION_DESCRIPTOR = msg({
	message: "A blocked sound doesn't play in this community. The sound itself isn't changed.",
	comment: 'Description under the blocked sounds heading in the community soundboard settings.',
});
export const SOUNDBOARD_BLOCKS_EMPTY_DESCRIPTOR = msg({
	message: 'No blocked sounds.',
	comment: 'Empty state of the blocked sounds list in the community soundboard settings.',
});
export const SOUNDBOARD_BLOCK_ACTION_DESCRIPTOR = msg({
	message: 'Block in this community',
	comment: 'Button in the community soundboard settings that blocks a sound so it no longer plays in this community.',
});
export const SOUNDBOARD_UNBLOCK_ACTION_DESCRIPTOR = msg({
	message: 'Unblock',
	comment: 'Button in the community soundboard settings that removes a block on a sound.',
});
export const SOUNDBOARD_BLOCKED_BADGE_DESCRIPTOR = msg({
	message: 'Blocked',
	comment:
		'Small badge on a sound in the community soundboard settings that shows the sound is blocked in this community.',
});
export const SOUNDBOARD_FROM_ANOTHER_COMMUNITY_BADGE_DESCRIPTOR = msg({
	message: 'From another community',
	comment:
		'Small badge on a sound in the community soundboard settings that shows the sound belongs to a different community.',
});
export const SOUNDBOARD_RECENT_EXTERNAL_TITLE_DESCRIPTOR = msg({
	message: 'Recently played from other communities',
	comment:
		'Heading of the list in the community soundboard settings of sounds from other communities that were played here recently.',
});
export const SOUNDBOARD_RECENT_EXTERNAL_EMPTY_DESCRIPTOR = msg({
	message: 'Nothing from other communities has been played here in the last 8 days.',
	comment:
		'Empty state of the recently played sounds from other communities list in the community soundboard settings.',
});
export const SOUNDBOARD_LAST_PLAYED_BY_DESCRIPTOR = msg({
	message: 'Last played by {name}',
	comment:
		'Line under a sound in the recently played list of the community soundboard settings. {name} is the member who played it last.',
});
export const SOUNDBOARD_BLOCKS_FULL_ERROR_DESCRIPTOR = msg({
	message: 'This community has blocked 1,000 sounds. Unblock one first.',
	comment: 'Error shown in the community soundboard settings when the limit of 1,000 blocked sounds is reached.',
});
export const SOUNDBOARD_BLOCKS_LOAD_ERROR_DESCRIPTOR = msg({
	message: 'The blocked sounds could not be loaded.',
	comment: 'Error shown in the community soundboard settings when the list of blocked sounds fails to load.',
});
export const SOUNDBOARD_REPORT_SOUND_ACTION_DESCRIPTOR = msg({
	message: 'Report sound',
	comment: 'Menu item on a sound in the soundboard picker that starts a report about the sound.',
});
export const SOUNDBOARD_REPORT_HEARD_SOUND_TITLE_DESCRIPTOR = msg({
	message: 'Report a sound you heard',
	comment: 'Button in the soundboard picker that opens the list of sounds the user heard, so they can report one.',
});
export const SOUNDBOARD_SOUNDS_YOU_HEARD_TITLE_DESCRIPTOR = msg({
	message: 'Sounds you heard',
	comment: "Title of the modal that lists sounds played in the user's calls so they can report one.",
});
export const SOUNDBOARD_SOUNDS_YOU_HEARD_HINT_DESCRIPTOR = msg({
	message: 'Sounds played in your calls since you opened the app show up here.',
	comment: 'Hint under the title of the sounds you heard modal. The list resets when the app is reopened.',
});
export const SOUNDBOARD_SOUNDS_YOU_HEARD_EMPTY_DESCRIPTOR = msg({
	message: 'No sounds heard yet.',
	comment: "Empty state of the sounds you heard modal when no sound has been played in the user's calls yet.",
});
export const SOUNDBOARD_PLAYED_BY_DESCRIPTOR = msg({
	message: 'Played by {name}',
	comment: 'Line under a sound in the sounds you heard modal. {name} is the person who played the sound in the call.',
});
export const SOUNDBOARD_REPORT_NOT_ALLOWED_ERROR_DESCRIPTOR = msg({
	message: "You can report a sound after hearing it in a call, or if it belongs to a community you're in.",
	comment:
		'Error toast when the user tries to report a sound they never heard and that is not from one of their communities.',
});
export const SOUNDBOARD_REPORT_UNAVAILABLE_ERROR_DESCRIPTOR = msg({
	message: 'This sound is no longer available to report.',
	comment: 'Error toast when the user tries to report a sound that was deleted or purged.',
});
export const SOUNDBOARD_REPORT_OWN_SOUND_ERROR_DESCRIPTOR = msg({
	message: "You can't report your own sound.",
	comment: 'Error toast when the user tries to report a sound they uploaded themselves.',
});
export const SOUNDBOARD_REPORT_START_ERROR_DESCRIPTOR = msg({
	message: 'The report could not be started. Try again in a moment.',
	comment: 'Error toast when the report for a sound could not be started because of a temporary failure.',
});
export const SOUNDBOARD_POLICY_ALLOW_SUGGESTIONS_LABEL_DESCRIPTOR = msg({
	message: 'Allow sound suggestions',
	comment:
		'Label of the switch in the community soundboard settings that lets members who cannot add community sounds suggest one for review.',
});
export const SOUNDBOARD_POLICY_ALLOW_SUGGESTIONS_HINT_DESCRIPTOR = msg({
	message: 'Members who cannot add sounds can suggest one. Members who can add sounds approve or reject it.',
	comment:
		'Hint under the allow-sound-suggestions switch. Members who can manage expressions add sounds directly and review the suggestions of other members.',
});
export const SOUNDBOARD_SUGGEST_SOUND_DESCRIPTOR = msg({
	message: 'Suggest a sound',
	comment:
		'Soundboard picker button that opens the editor to suggest a sound for the community soundboard. Shown to members who cannot add community sounds themselves.',
});
export const SOUNDBOARD_YOUR_SUGGESTIONS_DESCRIPTOR = msg({
	message: 'Your suggestions',
	comment:
		'Soundboard picker section heading for the sounds the user suggested to the community and that are waiting for review or were reviewed recently.',
});
export const SOUNDBOARD_SUGGEST_EDITOR_TITLE_DESCRIPTOR = msg({
	message: 'Suggest a sound',
	comment: 'Soundboard editor title when the user is suggesting a sound to the community instead of adding one.',
});
export const SOUNDBOARD_SUGGEST_SEND_DESCRIPTOR = msg({
	message: 'Send suggestion',
	comment: 'Soundboard editor save button when the user is suggesting a sound to the community.',
});
export const SOUNDBOARD_SUGGESTION_SENT_DESCRIPTOR = msg({
	message: 'Suggestion sent',
	comment: 'Toast shown after a sound was suggested to the community and now waits for review.',
});
export const SOUNDBOARD_SUGGESTION_STATUS_PENDING_DESCRIPTOR = msg({
	message: 'Pending',
	comment:
		'Status badge on a suggested soundboard sound that nobody has reviewed yet. Keep it short, it sits next to the sound name.',
});
export const SOUNDBOARD_SUGGESTION_STATUS_APPROVED_DESCRIPTOR = msg({
	message: 'Approved',
	comment:
		'Status badge on a suggested soundboard sound that was approved and added to the community. Keep it short, it sits next to the sound name.',
});
export const SOUNDBOARD_SUGGESTION_STATUS_REJECTED_DESCRIPTOR = msg({
	message: 'Rejected',
	comment:
		'Status badge on a suggested soundboard sound that was rejected by a reviewer. Keep it short, it sits next to the sound name.',
});
export const SOUNDBOARD_SUGGESTION_STATUS_WITHDRAWN_DESCRIPTOR = msg({
	message: 'Withdrawn',
	comment:
		'Status badge on a suggested soundboard sound that was taken back, either by the member who suggested it or because they left the community. Keep it short, it sits next to the sound name.',
});
export const SOUNDBOARD_SUGGESTION_REASON_DESCRIPTOR = msg({
	message: 'Reason: {reason}',
	comment:
		'Line under a rejected soundboard suggestion that shows why the reviewer rejected it. {reason} is the text the reviewer wrote.',
});
export const SOUNDBOARD_SUGGESTION_WITHDRAW_DESCRIPTOR = msg({
	message: 'Withdraw',
	comment:
		'Button and confirm button on a pending soundboard suggestion that takes the suggestion back so nobody reviews it.',
});
export const SOUNDBOARD_SUGGESTION_WITHDRAW_CONFIRM_DESCRIPTOR = msg({
	message: 'Withdraw {name}?',
	comment:
		'Confirmation title before the user takes back a pending soundboard suggestion. {name} is the name of the sound.',
});
export const SOUNDBOARD_SUGGESTIONS_EMPTY_DESCRIPTOR = msg({
	message: 'You have not suggested any sounds.',
	comment:
		'Empty state of the "Your suggestions" section in the soundboard picker when the user has no recent suggestions.',
});
export const SOUNDBOARD_SUGGESTIONS_REVIEW_EMPTY_DESCRIPTOR = msg({
	message: 'No suggestions are waiting for review.',
	comment:
		'Empty state of the suggestions list in the community soundboard settings when no member has a suggestion waiting.',
});
export const SOUNDBOARD_SUGGESTIONS_HEADING_DESCRIPTOR = msg({
	message: 'Suggestions',
	comment:
		'Heading of the section in the community soundboard settings that lists the sounds members suggested and that wait for review.',
});
export const SOUNDBOARD_SUGGESTIONS_WAITING_DESCRIPTOR = msg({
	message: '{count} waiting',
	comment:
		'Badge next to the suggestions heading in the community soundboard settings. {count} is the number of suggestions waiting for review.',
});
export const SOUNDBOARD_SUGGESTED_BY_DESCRIPTOR = msg({
	message: 'Suggested by {name}',
	comment:
		'Caption under a suggested sound in the community soundboard settings. {name} is the display name of the member who suggested it.',
});
export const SOUNDBOARD_SUGGESTION_APPROVE_DESCRIPTOR = msg({
	message: 'Approve',
	comment: 'Button on a suggested sound in the community soundboard settings that adds the sound to the community.',
});
export const SOUNDBOARD_SUGGESTION_REJECT_DESCRIPTOR = msg({
	message: 'Reject',
	comment: 'Button on a suggested sound in the community soundboard settings that declines the suggestion.',
});
export const SOUNDBOARD_SUGGESTION_APPROVE_TITLE_DESCRIPTOR = msg({
	message: 'Approve {name}',
	comment:
		'Title of the dialog where a reviewer approves a suggested sound. {name} is the name of the sound. The reviewer can still change the name and the emoji.',
});
export const SOUNDBOARD_SUGGESTION_REJECT_TITLE_DESCRIPTOR = msg({
	message: 'Reject {name}',
	comment: 'Title of the dialog where a reviewer rejects a suggested sound. {name} is the name of the sound.',
});
export const SOUNDBOARD_SUGGESTION_REASON_LABEL_DESCRIPTOR = msg({
	message: 'Reason (optional)',
	comment:
		'Label of the text field in the reject dialog where the reviewer can tell the member why the suggestion was rejected.',
});
export const SOUNDBOARD_SUGGESTION_MAKE_DEFAULT_DESCRIPTOR = msg({
	message: 'Make it a default sound',
	comment:
		"Label of the switch in the approve dialog that makes the sound a default sound, which shows up for every member in the community's voice channels.",
});
export const SOUNDBOARD_SUGGESTION_MAX_MEMBER_ERROR_DESCRIPTOR = msg({
	message: 'You already have 3 suggestions waiting. Withdraw one or wait for a review.',
	comment:
		'Error toast when suggesting a sound fails because the user already has the maximum of 3 suggestions waiting in this community.',
});
export const SOUNDBOARD_SUGGESTION_MAX_COMMUNITY_ERROR_DESCRIPTOR = msg({
	message: 'This community has 20 suggestions waiting. Try again after some are reviewed.',
	comment:
		'Error toast when suggesting a sound fails because the community already has the maximum of 20 suggestions waiting for review.',
});
export const SOUNDBOARD_SUGGESTIONS_DISABLED_ERROR_DESCRIPTOR = msg({
	message: 'This community is not taking sound suggestions.',
	comment: 'Error toast when suggesting a sound fails because the community turned sound suggestions off.',
});
export const SOUNDBOARD_SUGGESTION_NOT_NEEDED_ERROR_DESCRIPTOR = msg({
	message: 'You can add sounds to this community yourself, so there is nothing to suggest.',
	comment:
		'Error toast when a member who is allowed to add community sounds tries to suggest one. They can add the sound directly.',
});
export const SOUNDBOARD_SUGGESTION_APPROVE_FULL_ERROR_DESCRIPTOR = msg({
	message: 'This community has 100 sounds. Delete one before approving this suggestion.',
	comment:
		'Error toast when approving a suggested sound fails because the community already has the maximum of 100 sounds.',
});
export const SOUNDBOARD_SUGGESTION_GONE_ERROR_DESCRIPTOR = msg({
	message: 'This suggestion is no longer available.',
	comment:
		'Error toast when the user acts on a soundboard suggestion that was already reviewed, withdrawn or removed in the meantime.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_APPROVE_BY_SUMMARY = msg({
	message: '{actor} approved {sound}, suggested by {user}',
	comment:
		'Activity log summary for a suggested soundboard sound that was approved and added to the community. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold. {user} is the member who suggested it, shown as a clickable user chip.',
});
export const SOUNDBOARD_AUDIT_SUGGESTION_REJECT_BY_SUMMARY = msg({
	message: '{actor} rejected {sound}, suggested by {user}',
	comment:
		'Activity log summary for a suggested soundboard sound that was rejected. {actor} is the member who did it, shown as a clickable user chip, or the word System. {sound} is the name of the sound, shown in bold. {user} is the member who suggested it, shown as a clickable user chip.',
});
export const SOUNDBOARD_AUDIT_SUGGESTED_AS_ROW = msg({
	message: 'Suggested as {name}',
	comment:
		'Activity log detail line under an approved soundboard suggestion whose reviewer changed the name. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. {name} is the name the member originally suggested, shown in bold.',
});
export const SOUNDBOARD_AUDIT_REJECT_REASON_ROW = msg({
	message: 'Reason: {reason}',
	comment:
		'Activity log detail line under a rejected soundboard suggestion. It continues the entry summary, so it has no subject. {reason} is the text the reviewer gave for rejecting it.',
});
export const SOUNDBOARD_AUDIT_SUGGESTIONS_ON_ROW = msg({
	message: 'Sound suggestions turned on',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. Members who cannot add community sounds can now suggest one for review.',
});
export const SOUNDBOARD_AUDIT_SUGGESTIONS_OFF_ROW = msg({
	message: 'Sound suggestions turned off',
	comment:
		'Activity log detail line under an edited soundboard sound or settings change. It continues the entry summary, so it has no subject. It is a past tense record of a change already made, never an instruction to the reader. Members can no longer suggest sounds. Suggestions already waiting stay open for review.',
});
