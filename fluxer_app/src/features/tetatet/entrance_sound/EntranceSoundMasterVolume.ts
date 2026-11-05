// SPDX-License-Identifier: AGPL-3.0-or-later

import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {
	clampEntranceSoundVolume,
	ENTRANCE_SOUND_VOLUME_DEFAULT,
} from '@app/features/tetatet/entrance_sound/EntranceSoundVolume';
import {makeAutoObservable} from 'mobx';

/** Percent that scales every entrance sound this device plays. Kept on this device. */
class EntranceSoundMasterVolume {
	volume: number = ENTRANCE_SOUND_VOLUME_DEFAULT;

	constructor() {
		makeAutoObservable(this, {getVolume: false}, {autoBind: true});
		initializeStore(this, () =>
			makePersistent(this, 'TetatetEntranceSoundMasterVolume', ['volume'], {syncAcrossTabs: true}),
		);
	}

	getVolume(): number {
		return clampEntranceSoundVolume(this.volume);
	}

	setVolume(value: number): void {
		this.volume = clampEntranceSoundVolume(value);
	}

	reset(): void {
		this.volume = ENTRANCE_SOUND_VOLUME_DEFAULT;
	}
}

export default new EntranceSoundMasterVolume();
