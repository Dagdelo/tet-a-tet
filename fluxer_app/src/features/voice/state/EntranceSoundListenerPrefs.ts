// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {migrateEntranceSoundOverrides} from '@app/features/tetatet/entrance_sound/EntranceSoundVolume';
import {clampVoiceVolumePercent} from '@app/features/voice/utils/VoiceVolumeUtils';
import {makeAutoObservable} from 'mobx';

const logger = new Logger('EntranceSoundListenerPrefs');

class EntranceSoundListenerPrefs {
	volumes: Record<string, number> = {};
	localMutes: Record<string, boolean> = {};
	volumesMigratedV1 = false;

	constructor() {
		makeAutoObservable(
			this,
			{
				getOverride: false,
				isMuted: false,
			},
			{autoBind: true},
		);
		initializeStore(this, () => this.initPersistence());
	}

	private async initPersistence(): Promise<void> {
		await makePersistent(this, 'EntranceSoundListenerPrefs', ['volumes', 'localMutes', 'volumesMigratedV1'], {
			onRehydrated: () => this.migrateVolumes(),
		});
		this.migrateVolumes();
	}

	migrateVolumes(): void {
		if (this.volumesMigratedV1) return;
		this.volumes = migrateEntranceSoundOverrides(this.volumes);
		this.volumesMigratedV1 = true;
	}

	/** The per-person volume, or null when this person follows the master entrance sound volume. */
	getOverride(userId: string): number | null {
		const stored = this.volumes[userId];
		return stored === undefined ? null : clampVoiceVolumePercent(stored);
	}

	clearVolume(userId: string): void {
		if (!(userId in this.volumes)) return;
		const {[userId]: _removed, ...rest} = this.volumes;
		this.volumes = rest;
		logger.debug(`Cleared entrance volume override for ${userId}`);
	}

	setVolume(userId: string, volume: number): void {
		const clamped = clampVoiceVolumePercent(volume);
		this.volumes = {...this.volumes, [userId]: clamped};
		logger.debug(`Set entrance volume for ${userId}: ${clamped}`);
	}

	isMuted(userId: string): boolean {
		return this.localMutes[userId] ?? false;
	}

	setMuted(userId: string, muted: boolean): void {
		this.localMutes = {...this.localMutes, [userId]: muted};
		logger.debug(`Set entrance mute for ${userId}: ${muted}`);
	}
}

export default new EntranceSoundListenerPrefs();
