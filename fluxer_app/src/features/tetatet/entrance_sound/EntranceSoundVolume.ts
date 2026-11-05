// SPDX-License-Identifier: AGPL-3.0-or-later

export const ENTRANCE_SOUND_VOLUME_DEFAULT = 100;
export const ENTRANCE_SOUND_VOLUME_MAX = 200;

export function clampEntranceSoundVolume(value: number): number {
	if (!Number.isFinite(value)) return ENTRANCE_SOUND_VOLUME_DEFAULT;
	return Math.round(Math.max(0, Math.min(ENTRANCE_SOUND_VOLUME_MAX, value)));
}

interface ResolveEntranceSoundVolumeInput {
	masterPercent: number;
	/** The per-person value, or null when the listener never set one. */
	overridePercent: number | null;
	muted: boolean;
}

/**
 * Percent applied to one person's entrance sound, before the output device volume.
 * A per-person value replaces the master value instead of multiplying with it. Mute wins over both.
 */
export function resolveEntranceSoundVolume({
	masterPercent,
	overridePercent,
	muted,
}: ResolveEntranceSoundVolumeInput): number {
	if (muted) return 0;
	return clampEntranceSoundVolume(overridePercent ?? masterPercent);
}

/**
 * Before the master volume existed, every stored per-person value was the only volume control, so a stored
 * value is an explicit override. A stored 100 is the old default, which people also reach by dragging back to
 * the middle, so it becomes "unset" and follows the master volume. Only exactly 100 is unset. Values outside
 * 0 to 200 are clamped, and values that are not numbers are dropped.
 */
export function migrateEntranceSoundOverrides(volumes: Record<string, number>): Record<string, number> {
	const migrated: Record<string, number> = {};
	for (const [userId, value] of Object.entries(volumes)) {
		if (typeof value !== 'number' || !Number.isFinite(value)) continue;
		if (value === ENTRANCE_SOUND_VOLUME_DEFAULT) continue;
		migrated[userId] = Math.max(0, Math.min(ENTRANCE_SOUND_VOLUME_MAX, value));
	}
	return migrated;
}
