// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {SOUNDBOARD_RECENTLY_HEARD_LIMIT} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {makeAutoObservable} from 'mobx';

export interface SoundboardHeardEntry {
	soundId: string;
	name: string;
	ownerKind: string;
	ownerId: string;
	senderId: string;
	heardAt: number;
}

class SoundboardRecentlyHeard {
	entries: Array<SoundboardHeardEntry> = [];

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
	}

	record(entry: SoundboardHeardEntry): void {
		this.entries = [entry, ...this.entries.filter((e) => e.soundId !== entry.soundId)].slice(
			0,
			SOUNDBOARD_RECENTLY_HEARD_LIMIT,
		);
	}

	reset(): void {
		this.entries = [];
	}
}

const soundboardRecentlyHeard = new SoundboardRecentlyHeard();

ResettableStates.register(soundboardRecentlyHeard, () => soundboardRecentlyHeard.reset());

export default soundboardRecentlyHeard;
