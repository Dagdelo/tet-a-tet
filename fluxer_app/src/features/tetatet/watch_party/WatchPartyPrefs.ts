// SPDX-License-Identifier: AGPL-3.0-or-later

import {makePersistent} from '@app/features/platform/utils/MobXPersistence';
import {initializeStore} from '@app/features/platform/utils/StoreInitialization';
import {makeAutoObservable} from 'mobx';

class WatchPartyPrefs {
	duckingEnabled = true;
	youtubeConsent = false;
	captionsEnabled = false;
	waitForEveryone = true;

	constructor() {
		makeAutoObservable(this, {}, {autoBind: true});
		initializeStore(this, () =>
			makePersistent(this, 'TetatetWatchParty', [
				'duckingEnabled',
				'youtubeConsent',
				'captionsEnabled',
				'waitForEveryone',
			]),
		);
	}

	setDuckingEnabled(enabled: boolean): void {
		this.duckingEnabled = enabled;
	}

	agreeToYouTube(): void {
		this.youtubeConsent = true;
	}

	setCaptionsEnabled(enabled: boolean): void {
		this.captionsEnabled = enabled;
	}

	setWaitForEveryone(enabled: boolean): void {
		this.waitForEveryone = enabled;
	}
}

export default new WatchPartyPrefs();
