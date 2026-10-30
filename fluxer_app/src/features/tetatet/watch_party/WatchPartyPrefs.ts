// SPDX-License-Identifier: AGPL-3.0-or-later

import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeAutoObservable} from 'mobx';

class WatchPartyPrefs {
	duckingEnabled = true;
	youtubeConsent = false;

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, () => makePersistent(this, 'TetatetWatchParty', ['duckingEnabled', 'youtubeConsent']));
	}

	setDuckingEnabled(enabled: boolean): void {
		this.duckingEnabled = enabled;
	}

	agreeToYouTube(): void {
		this.youtubeConsent = true;
	}
}

export default new WatchPartyPrefs();
