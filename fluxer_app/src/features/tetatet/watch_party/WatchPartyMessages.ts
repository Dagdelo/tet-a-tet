// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const WATCH_TOGETHER_DESCRIPTOR = msg({
	message: 'Watch together',
	comment: 'Voice call button and modal title that starts a YouTube watch party everyone in the call can join.',
});
export const WATCH_PARTY_MESH_DESCRIPTOR = msg({
	message: 'Watch parties need a server call and do not work in peer-to-peer calls.',
	comment: 'Tooltip on the disabled watch party button in a peer-to-peer voice call.',
});
export const WATCH_PARTY_UNSUPPORTED_DESCRIPTOR = msg({
	message: 'Watch parties are not available in this call.',
	comment: 'Tooltip on the disabled watch party button when the call cannot carry watch party data.',
});
export const WATCH_PARTY_OPEN_CALL_VIEW_DESCRIPTOR = msg({
	message: 'Open the call view to watch.',
	comment: 'Toast when a watch party is running but the player is not on screen.',
});
export const WATCH_PARTY_IN_PROGRESS_DESCRIPTOR = msg({
	message: 'Watch party in progress',
	comment: 'Notice in the small call view while a watch party runs and its player is not on screen.',
});
export const WATCH_PARTY_OPEN_CALL_VIEW_ACTION_DESCRIPTOR = msg({
	message: 'Open the call view to watch',
	comment: 'Button in the small call view that opens the full call view, where the watch party player is.',
});
export const WATCH_PARTY_LINK_LABEL_DESCRIPTOR = msg({
	message: 'YouTube link',
	comment: 'Label for the field where the user pastes a YouTube video link.',
});
export const WATCH_PARTY_LINK_INVALID_DESCRIPTOR = msg({
	message: 'Paste a link to a YouTube video.',
	comment: 'Error under the link field when the text is not a YouTube video link.',
});
export const WATCH_PARTY_START_DESCRIPTOR = msg({
	message: 'Start',
	comment: 'Button that starts a watch party with the pasted video.',
});
export const WATCH_PARTY_CHANGE_VIDEO_DESCRIPTOR = msg({
	message: 'Change video',
	comment: 'Host button and modal title for switching the watch party to another video.',
});
export const WATCH_PARTY_CHANGE_DESCRIPTOR = msg({
	message: 'Change',
	comment: 'Button that switches the watch party to the pasted video.',
});
export const WATCH_PARTY_CONSENT_DESCRIPTOR = msg({
	message:
		'Watch parties use YouTube API Services. By continuing, you agree to the YouTube Terms of Service. When the player loads, Google receives your IP address and information about your device, as described in the Google Privacy Policy and our privacy policy.',
	comment: 'Consent text shown once before the YouTube player loads for the first time.',
});
export const WATCH_PARTY_YOUTUBE_TERMS_DESCRIPTOR = msg({
	message: 'YouTube Terms of Service',
	comment: 'Link to the YouTube Terms of Service. Keep the name of the document.',
});
export const WATCH_PARTY_GOOGLE_PRIVACY_DESCRIPTOR = msg({
	message: 'Google Privacy Policy',
	comment: 'Link to the Google Privacy Policy. Keep the name of the document.',
});
export const WATCH_PARTY_OUR_PRIVACY_DESCRIPTOR = msg({
	message: 'Our privacy policy',
	comment: 'Link to the privacy policy of this chat service.',
});
export const WATCH_PARTY_AGREE_DESCRIPTOR = msg({
	message: 'Agree and continue',
	comment: 'Button that accepts the YouTube terms and loads the player.',
});
export const WATCH_PARTY_HOSTED_BY_DESCRIPTOR = msg({
	message: 'Hosted by {name}',
	comment: 'Shows who controls the watch party. {name} is a display name.',
});
export const WATCH_PARTY_YOU_ARE_HOST_DESCRIPTOR = msg({
	message: 'You are the host',
	comment: 'Shown to the person who controls the watch party.',
});
export const WATCH_PARTY_PASS_CONTROL_DESCRIPTOR = msg({
	message: 'Pass control',
	comment: 'Host button that hands control of the watch party to someone else.',
});
export const WATCH_PARTY_PASS_CONTROL_TO_DESCRIPTOR = msg({
	message: 'Pass control to {name}',
	comment: 'Accessible label for a button that makes {name} the watch party host.',
});
export const WATCH_PARTY_NOBODY_JOINED_DESCRIPTOR = msg({
	message: 'Nobody else has joined yet.',
	comment: 'Shown in the pass control list when no one else has pressed Join.',
});
export const WATCH_PARTY_END_DESCRIPTOR = msg({
	message: 'End',
	comment: 'Host button that ends the watch party for everyone.',
});
export const WATCH_PARTY_JOIN_DESCRIPTOR = msg({
	message: 'Join',
	comment: 'Button that starts playback in sync with the watch party host.',
});
export const WATCH_PARTY_SYNC_NOW_DESCRIPTOR = msg({
	message: 'Sync now',
	comment: 'Button that jumps back to the watch party host position after pausing or seeking on your own.',
});
export const WATCH_PARTY_DUCKING_DESCRIPTOR = msg({
	message: 'Lower the video while others talk',
	comment: 'Toggle that turns the video volume down while someone else in the call speaks.',
});
export const WATCH_PARTY_ERROR_UNAVAILABLE_DESCRIPTOR = msg({
	message: 'This video is not available.',
	comment: 'Player error for a removed, private or invalid video.',
});
export const WATCH_PARTY_ERROR_EMBED_DESCRIPTOR = msg({
	message: 'The owner does not allow this video to be played here.',
	comment: 'Player error when the video owner disabled embedding.',
});
export const WATCH_PARTY_ERROR_REFERRER_DESCRIPTOR = msg({
	message: 'YouTube refused to play this video in this app.',
	comment: 'Player error when YouTube rejects the player because of a missing referrer.',
});
export const WATCH_PARTY_ERROR_GENERIC_DESCRIPTOR = msg({
	message: 'This video cannot play here.',
	comment: 'Player error for any other playback failure.',
});
export const WATCH_PARTY_LOAD_FAILED_DESCRIPTOR = msg({
	message: 'Could not load the YouTube player.',
	comment: 'Shown when the YouTube player script fails to load.',
});
export const WATCH_PARTY_PLAYER_LABEL_DESCRIPTOR = msg({
	message: 'YouTube video player',
	comment: 'Accessible name of the embedded watch party player.',
});
export const WATCH_PARTY_REGION_LABEL_DESCRIPTOR = msg({
	message: 'Watch party',
	comment: 'Accessible name of the panel that holds the watch party player and controls.',
});
export const WATCH_PARTY_SOMEONE_DESCRIPTOR = msg({
	message: 'Someone',
	comment: 'Fallback display name when the watch party host is not a known user.',
});
