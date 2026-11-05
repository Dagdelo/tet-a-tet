// SPDX-License-Identifier: AGPL-3.0-or-later

import SoundboardSpeaking from '@app/features/tetatet/soundboard/speaking/SoundboardSpeaking';
import Users from '@app/features/user/state/Users';

interface OwnEntranceSoundPost {
	// Length of the joiner's own entrance sound, from their entrance sound library.
	durationMs: number;
	// The play request. It rejects when the server refuses it (rate limit, not in the channel, unknown sound).
	post: () => Promise<unknown>;
	isStillInChannel: () => boolean;
}

// The server sends ENTRANCE_SOUND_PLAY to the other members only, so the joiner never hears their own entrance
// sound. When the server accepts the play request, which is the moment it dispatches the sound to the others,
// the joiner's own avatar rings for the sound's known length. A refused request rings nothing and rethrows for
// the caller's existing handling. Other members get no ring: they already see the join.
export async function postEntranceSoundWithOwnRing({
	durationMs,
	post,
	isStillInChannel,
}: OwnEntranceSoundPost): Promise<void> {
	const generation = SoundboardSpeaking.generation;
	await post();
	// A leave or reconnect while the request was out clears the store; a stale answer must not ring again.
	if (SoundboardSpeaking.generation !== generation) return;
	if (!isStillInChannel()) return;
	const userId = Users.currentUserId;
	if (!userId) return;
	SoundboardSpeaking.beginFor(userId, durationMs);
}
