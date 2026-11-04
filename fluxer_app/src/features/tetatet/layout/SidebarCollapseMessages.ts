// SPDX-License-Identifier: AGPL-3.0-or-later

import {msg} from '@lingui/core/macro';

export const COLLAPSE_LIST_LABEL = msg({
	message: 'Collapse conversations',
	comment: 'Accessible name and tooltip of the button in the DM list that folds the list to a narrow strip.',
});
export const EXPAND_LIST_LABEL = msg({
	message: 'Expand conversations',
	comment: 'Accessible name and tooltip of the button at the top of the narrow DM strip that restores the full list.',
});
export const STRIP_LABEL = msg({
	message: 'Conversations',
	comment: 'Accessible name of the narrow DM strip, shown when the DM list is collapsed.',
});
export const STRIP_UNREAD = msg({
	message: 'unread',
	comment:
		'Lowercase screen-reader suffix after a conversation name in the narrow DM strip when it has unread messages.',
});
export const TOGGLE_DM_LIST_DESCRIPTOR = msg({
	message: 'Collapse or expand the conversation list',
	comment: 'Keyboard shortcut action label shown in the shortcuts list and keybind editor. Keep short, sentence case.',
});
export const CALL_MENU_LABEL = msg({
	message: 'Call menu',
	comment:
		'Accessible name of the button in the narrow user area that opens the call controls, the link back to the call and the connection details.',
});
export const CALL_MENU_DIALOG_LABEL = msg({
	message: 'Call controls',
	comment: 'Accessible name of the panel opened by the call menu button in the narrow user area.',
});
export const CALL_JUMP_TO = msg({
	message: 'Jump to {channelSourceLabel}',
	comment:
		'Tooltip / aria label on a button that jumps to the channel. {channelSourceLabel} is the channel or DM name.',
});
export const COMPACT_CONNECTING = msg({
	message: 'Connecting...',
	comment: 'Voice connection status while joining or reconnecting.',
	context: 'voice-connection-status',
});
export const COMPACT_DISCONNECTED = msg({
	message: 'Disconnected',
	comment: 'Voice connection status when not connected.',
	context: 'voice-connection-status',
});
