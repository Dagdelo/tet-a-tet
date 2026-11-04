// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {fetchSoundboardMe} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import SoundboardUserState from '@app/features/tetatet/soundboard/state/SoundboardUserState';
import type {SoundboardMeResponse, SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {makeAutoObservable, runInAction} from 'mobx';

const logger = new Logger('SoundboardLibrary');

const URL_REFRESH_MARGIN_MS = 30_000;

class SoundboardLibrary {
	sounds: Array<SoundboardSoundEntry> = [];
	loaded = false;
	loading = false;
	error: string | null = null;
	private loadPromise: Promise<void> | null = null;
	private followUp: Promise<void> | null = null;
	private session = 0;

	constructor() {
		makeAutoObservable<SoundboardLibrary, 'loadPromise' | 'followUp' | 'session'>(
			this,
			{loadPromise: false, followUp: false, session: false},
			{autoBind: true},
		);
	}

	applyMe(me: SoundboardMeResponse): void {
		this.sounds = me.sounds;
		this.loaded = true;
		this.error = null;
		SoundboardUserState.applyMe(me);
	}

	async load(force = false): Promise<void> {
		if (this.loadPromise) {
			if (!force) return this.loadPromise;
			const session = this.session;
			this.followUp ??= this.loadPromise.then(() => {
				if (this.session !== session) return;
				this.followUp = null;
				return this.load(true);
			});
			return this.followUp;
		}
		if (this.loaded && !force) return;
		const session = this.session;
		const request = (async () => {
			runInAction(() => {
				this.loading = true;
			});
			try {
				const me = await fetchSoundboardMe();
				if (this.session !== session) return;
				runInAction(() => this.applyMe(me));
			} catch (error) {
				if (this.session !== session) return;
				const status = (error as {status?: unknown} | null)?.status;
				logger.warn('Failed to load soundboard library', {status: typeof status === 'number' ? status : undefined});
				runInAction(() => {
					this.error = 'load_failed';
				});
			} finally {
				if (this.session === session) {
					runInAction(() => {
						this.loading = false;
					});
					this.loadPromise = null;
				}
			}
		})();
		this.loadPromise = request;
		return request;
	}

	add(entry: SoundboardSoundEntry): void {
		this.sounds = [entry, ...this.sounds.filter((sound) => sound.id !== entry.id)];
	}

	replace(entry: SoundboardSoundEntry): void {
		this.sounds = this.sounds.map((sound) => (sound.id === entry.id ? entry : sound));
	}

	remove(id: string): void {
		this.sounds = this.sounds.filter((sound) => sound.id !== id);
	}

	getById(id: string): SoundboardSoundEntry | null {
		return this.sounds.find((sound) => sound.id === id) ?? null;
	}

	async urlFor(id: string): Promise<string | null> {
		if (!this.isUrlFresh(this.getById(id))) {
			await this.load(true);
		}
		const entry = this.getById(id);
		return entry?.url && this.isUrlFresh(entry) ? entry.url : null;
	}

	private isUrlFresh(entry: SoundboardSoundEntry | null): boolean {
		if (!entry?.url) return false;
		if (entry.url_expires_at === undefined) return true;
		return entry.url_expires_at - SoundboardServerClock.serverNow() > URL_REFRESH_MARGIN_MS;
	}

	reset(): void {
		this.session++;
		this.sounds = [];
		this.loaded = false;
		this.loading = false;
		this.error = null;
		this.loadPromise = null;
		this.followUp = null;
	}
}

const soundboardLibrary = new SoundboardLibrary();

ResettableStates.register(soundboardLibrary, () => soundboardLibrary.reset());
SoundboardUserState.setRefetch(() => soundboardLibrary.load(true));

export default soundboardLibrary;
