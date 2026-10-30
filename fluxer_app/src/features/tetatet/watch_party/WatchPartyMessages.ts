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
export const WATCH_PARTY_QUEUE_TITLE_DESCRIPTOR = msg({
	message: 'Up next',
	comment: 'Heading of the watch party queue, the list of videos that play after the current one.',
});
export const WATCH_PARTY_QUEUE_EMPTY_DESCRIPTOR = msg({
	message: 'Nothing in the queue yet.',
	comment: 'Shown in the watch party queue when it has no videos.',
});
export const WATCH_PARTY_ADD_TO_QUEUE_DESCRIPTOR = msg({
	message: 'Add to queue',
	comment: 'Button that adds a pasted YouTube link to the end of the watch party queue.',
});
export const WATCH_PARTY_PLAY_NOW_DESCRIPTOR = msg({
	message: 'Play now',
	comment: 'Host button that switches the watch party to a video right away.',
});
export const WATCH_PARTY_ADDED_BY_DESCRIPTOR = msg({
	message: 'Added by {name}',
	comment: 'Under a video in the watch party queue. {name} is the display name of the person who added it.',
});
export const WATCH_PARTY_PLAY_ITEM_DESCRIPTOR = msg({
	message: 'Play {video} now',
	comment: 'Accessible label of a queue button. {video} is a YouTube video id such as dQw4w9WgXcQ.',
});
export const WATCH_PARTY_MOVE_UP_DESCRIPTOR = msg({
	message: 'Move {video} up',
	comment: 'Accessible label of a queue button. {video} is a YouTube video id such as dQw4w9WgXcQ.',
});
export const WATCH_PARTY_MOVE_DOWN_DESCRIPTOR = msg({
	message: 'Move {video} down',
	comment: 'Accessible label of a queue button. {video} is a YouTube video id such as dQw4w9WgXcQ.',
});
export const WATCH_PARTY_REMOVE_ITEM_DESCRIPTOR = msg({
	message: 'Remove {video}',
	comment: 'Accessible label of a queue button. {video} is a YouTube video id such as dQw4w9WgXcQ.',
});
export const WATCH_PARTY_MOVED_TO_DESCRIPTOR = msg({
	message: 'Moved to {position} of {count}',
	comment: 'Announced to screen readers after a video moves in the watch party queue.',
});
export const WATCH_PARTY_AUTOPLAY_DESCRIPTOR = msg({
	message: 'Autoplay next',
	comment: 'Host toggle: when a video ends, the next one in the queue starts for everyone.',
});
export const WATCH_PARTY_PLAY_NEXT_DESCRIPTOR = msg({
	message: 'Play next',
	comment: 'Host button that starts the first video in the queue after the current one ended.',
});
export const WATCH_PARTY_PLAY_DESCRIPTOR = msg({
	message: 'Play',
	comment: 'Host button shown when the browser blocked the next video from starting on its own.',
});
export const WATCH_PARTY_NACK_FULL_DESCRIPTOR = msg({
	message: 'The queue is full.',
	comment: 'Error when a video cannot be added because the watch party queue has no room left.',
});
export const WATCH_PARTY_NACK_DUPLICATE_DESCRIPTOR = msg({
	message: 'That video is already playing or in the queue.',
	comment: 'Error when the same video is added to the watch party queue twice.',
});
export const WATCH_PARTY_NACK_LIMIT_DESCRIPTOR = msg({
	message: 'You already have {count} videos in the queue.',
	comment: 'Error when one person has too many videos in the watch party queue. {count} is a number.',
});
export const WATCH_PARTY_NACK_RATE_DESCRIPTOR = msg({
	message: 'Wait a moment before adding another video.',
	comment: 'Error when someone adds videos to the watch party queue too fast.',
});
export const WATCH_PARTY_ADD_HOST_CHANGED_DESCRIPTOR = msg({
	message: 'The host changed before your video was added. Add it again?',
	comment: 'Shown under the queue link field when control passed to someone else while the video was being added.',
});
export const WATCH_PARTY_ASK_FOR_CONTROL_DESCRIPTOR = msg({
	message: 'Ask for control',
	comment: 'Button that asks the watch party host to hand over control.',
});
export const WATCH_PARTY_ASKED_DESCRIPTOR = msg({
	message: 'Asked',
	comment: 'Disabled button text after asking the watch party host for control.',
});
export const WATCH_PARTY_ASKS_FOR_CONTROL_DESCRIPTOR = msg({
	message: '{name} asks for control',
	comment: 'Shown to the watch party host. {name} is the display name of the person asking.',
});
export const WATCH_PARTY_ACCEPT_DESCRIPTOR = msg({
	message: 'Accept',
	comment: 'Host button that hands control of the watch party to the person who asked.',
});
export const WATCH_PARTY_DECLINE_DESCRIPTOR = msg({
	message: 'Decline',
	comment: 'Host button that turns down a request for control of the watch party.',
});
export const WATCH_PARTY_ACCEPT_FROM_DESCRIPTOR = msg({
	message: 'Accept {name}',
	comment: 'Accessible label of the button that hands control to {name}, a display name.',
});
export const WATCH_PARTY_DECLINE_FROM_DESCRIPTOR = msg({
	message: 'Decline {name}',
	comment: 'Accessible label of the button that turns down the request from {name}, a display name.',
});
export const WATCH_PARTY_REPLY_DECLINED_DESCRIPTOR = msg({
	message: '{name} said no.',
	comment: 'Shown after the watch party host declined a request for control. {name} is the host.',
});
export const WATCH_PARTY_REPLY_EXPIRED_DESCRIPTOR = msg({
	message: 'No answer from {name}.',
	comment: 'Shown when a request for control of the watch party got no answer. {name} is the host.',
});
export const WATCH_PARTY_REPLY_BUSY_DESCRIPTOR = msg({
	message: '{name} has too many requests.',
	comment: 'Shown when the watch party host already has too many open requests for control. {name} is the host.',
});
export const WATCH_PARTY_OLDER_VERSION_DESCRIPTOR = msg({
	message: 'Older version: the queue will not carry over',
	comment: 'Next to a person in the pass control list whose app does not support the watch party queue.',
});
export const WATCH_PARTY_WAITING_FOR_DESCRIPTOR = msg({
	message: 'Waiting for {names}',
	comment: 'The watch party is paused until these people catch up. {names} is a list of display names.',
});
export const WATCH_PARTY_WAITING_SOMEONE_DESCRIPTOR = msg({
	message: 'Waiting for someone to catch up',
	comment: 'The watch party is paused while someone loads the video.',
});
export const WATCH_PARTY_CONTINUE_WITHOUT_DESCRIPTOR = msg({
	message: 'Continue without them',
	comment: 'Host button that resumes the watch party without waiting for people who are still loading.',
});
export const WATCH_PARTY_EXCLUDED_DESCRIPTOR = msg({
	message: 'Continuing without you while your video loads',
	comment: 'Shown to someone whose video keeps loading: the others keep watching and they catch up later.',
});
export const WATCH_PARTY_WAIT_FOR_EVERYONE_DESCRIPTOR = msg({
	message: 'Wait for everyone',
	comment: 'Host toggle: pause the watch party for a few seconds while someone loads the video.',
});
export const WATCH_PARTY_CAPTIONS_DESCRIPTOR = msg({
	message: 'Captions',
	comment: 'Toggle that turns YouTube captions on or off for you only.',
});
export const WATCH_PARTY_CAPTIONS_REOPEN_DESCRIPTOR = msg({
	message: 'Applies when the player opens again',
	comment: 'Under the captions toggle when the player cannot change captions while open.',
});
export const WATCH_PARTY_PLAYING_ELSEWHERE_DESCRIPTOR = msg({
	message: 'Playing in another view',
	comment: 'Shown in place of the player when the watch party video is playing in another open view.',
});
export const WATCH_PARTY_WATCH_HERE_DESCRIPTOR = msg({
	message: 'Watch here',
	comment: 'Button that moves the watch party player to this view.',
});
