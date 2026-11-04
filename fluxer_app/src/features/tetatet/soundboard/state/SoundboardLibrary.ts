// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {fetchSoundboardMe} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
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

	constructor() {
		makeAutoObservable<SoundboardLibrary, 'loadPromise'>(this, {loadPromise: false}, {autoBind: true});
	}

	applyMe(me: SoundboardMeResponse): void {
		this.sounds = me.sounds;
		this.loaded = true;
		this.error = null;
	}

	async load(force = false): Promise<void> {
		if (this.loadPromise) return this.loadPromise;
		if (this.loaded && !force) return;
		const request = (async () => {
			runInAction(() => {
				this.loading = true;
			});
			try {
				const me = await fetchSoundboardMe();
				runInAction(() => this.applyMe(me));
			} catch (error) {
				const status = (error as {status?: unknown} | null)?.status;
				logger.warn('Failed to load soundboard library', {status: typeof status === 'number' ? status : undefined});
				runInAction(() => {
					this.error = 'load_failed';
				});
			} finally {
				runInAction(() => {
					this.loading = false;
				});
				this.loadPromise = null;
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
		this.sounds = [];
		this.loaded = false;
		this.loading = false;
		this.error = null;
		this.loadPromise = null;
	}
}

const soundboardLibrary = new SoundboardLibrary();

ResettableStates.register(soundboardLibrary, () => soundboardLibrary.reset());

export default soundboardLibrary;
