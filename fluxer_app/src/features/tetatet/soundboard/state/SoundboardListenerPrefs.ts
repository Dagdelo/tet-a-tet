// SPDX-License-Identifier: AGPL-3.0-or-later

import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeAutoObservable} from 'mobx';

class SoundboardListenerPrefs {
	mutedSoundIds: Array<string> = [];

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, () => makePersistent(this, 'TetatetSoundboardListener', ['mutedSoundIds']));
	}

	isSoundMuted(id: string): boolean {
		return this.mutedSoundIds.includes(id);
	}

	toggleSoundMuted(id: string): void {
		this.mutedSoundIds = this.isSoundMuted(id)
			? this.mutedSoundIds.filter((muted) => muted !== id)
			: [...this.mutedSoundIds, id];
	}
}

export default new SoundboardListenerPrefs();
