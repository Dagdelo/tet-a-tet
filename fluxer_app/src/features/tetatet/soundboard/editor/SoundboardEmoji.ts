// SPDX-License-Identifier: AGPL-3.0-or-later

import {SOUNDBOARD_EMOJI_MAX_LENGTH} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

/**
 * The API stores the emoji as a plain string of at most SOUNDBOARD_EMOJI_MAX_LENGTH characters, and every
 * surface renders it as text. So only unicode emoji are stored, as their literal characters. A custom guild
 * emoji has no surrogates and returns null.
 */
export function soundboardEmojiFromPicker(emoji: {surrogates?: string | null}): string | null {
	const value = emoji.surrogates?.trim();
	if (!value || value.length > SOUNDBOARD_EMOJI_MAX_LENGTH) return null;
	return value;
}
