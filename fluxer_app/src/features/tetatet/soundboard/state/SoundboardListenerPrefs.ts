// SPDX-License-Identifier: AGPL-3.0-or-later

import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import type {SoundboardPickerSort} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {makeAutoObservable} from 'mobx';

class SoundboardListenerPrefs {
	mutedSoundIds: Array<string> = [];
	pickerSort: SoundboardPickerSort = 'recent';

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, () => makePersistent(this, 'TetatetSoundboardListener', ['mutedSoundIds', 'pickerSort']));
	}

	setPickerSort(sort: SoundboardPickerSort): void {
		this.pickerSort = sort;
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
