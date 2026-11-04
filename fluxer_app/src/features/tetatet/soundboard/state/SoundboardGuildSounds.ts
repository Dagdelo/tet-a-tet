// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {fetchGuildSounds} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {makeAutoObservable, runInAction} from 'mobx';

const logger = new Logger('SoundboardGuildSounds');

const URL_REFRESH_MARGIN_MS = 30_000;

export interface SoundboardGuildSoundsState {
	sounds: Array<SoundboardSoundEntry>;
	loaded: boolean;
	loading: boolean;
	error: string | null;
}

const EMPTY_STATE: SoundboardGuildSoundsState = Object.freeze({
	sounds: [],
	loaded: false,
	loading: false,
	error: null,
}) as SoundboardGuildSoundsState;

class SoundboardGuildSounds {
	private guilds = new Map<string, SoundboardGuildSoundsState>();
	private loadPromises = new Map<string, Promise<void>>();
	private generation = 0;

	constructor() {
		makeAutoObservable<SoundboardGuildSounds, 'loadPromises' | 'generation'>(
			this,
			{loadPromises: false, generation: false},
			{autoBind: true},
		);
	}

	get(guildId: string): SoundboardGuildSoundsState {
		return this.guilds.get(guildId) ?? EMPTY_STATE;
	}

	private ensure(guildId: string): SoundboardGuildSoundsState {
		let state = this.guilds.get(guildId);
		if (!state) {
			this.guilds.set(guildId, {sounds: [], loaded: false, loading: false, error: null});
			state = this.guilds.get(guildId)!;
		}
		return state;
	}

	async load(guildId: string, opts?: {force?: boolean}): Promise<void> {
		const pending = this.loadPromises.get(guildId);
		if (pending) return pending;
		if (this.get(guildId).loaded && !opts?.force) return;
		const generation = this.generation;
		let request!: Promise<void>;
		request = (async () => {
			runInAction(() => {
				this.ensure(guildId).loading = true;
			});
			try {
				const response = await fetchGuildSounds(guildId);
				if (generation !== this.generation) return;
				runInAction(() => {
					const state = this.ensure(guildId);
					state.sounds = response.sounds;
					state.loaded = true;
					state.error = null;
				});
			} catch (error) {
				if (generation !== this.generation) return;
				const status = (error as {status?: unknown} | null)?.status;
				logger.warn('Failed to load guild sounds', {status: typeof status === 'number' ? status : undefined});
				runInAction(() => {
					this.ensure(guildId).error = 'load_failed';
				});
			} finally {
				if (generation === this.generation) {
					runInAction(() => {
						this.ensure(guildId).loading = false;
					});
					if (this.loadPromises.get(guildId) === request) this.loadPromises.delete(guildId);
				}
			}
		})();
		this.loadPromises.set(guildId, request);
		return request;
	}

	upsert(guildId: string, entry: SoundboardSoundEntry): void {
		const state = this.ensure(guildId);
		if (state.sounds.some((sound) => sound.id === entry.id)) {
			state.sounds = state.sounds.map((sound) => (sound.id === entry.id ? entry : sound));
		} else {
			state.sounds = [entry, ...state.sounds];
		}
	}

	remove(guildId: string, soundId: string): void {
		const state = this.guilds.get(guildId);
		if (!state) return;
		state.sounds = state.sounds.filter((sound) => sound.id !== soundId);
	}

	defaultsCount(guildId: string): number {
		return this.get(guildId).sounds.filter((sound) => sound.is_default).length;
	}

	async urlFor(guildId: string, soundId: string): Promise<string | null> {
		if (!this.isUrlFresh(this.find(guildId, soundId))) {
			await this.load(guildId, {force: true});
		}
		const entry = this.find(guildId, soundId);
		return entry?.url && this.isUrlFresh(entry) ? entry.url : null;
	}

	private find(guildId: string, soundId: string): SoundboardSoundEntry | null {
		return this.get(guildId).sounds.find((sound) => sound.id === soundId) ?? null;
	}

	private isUrlFresh(entry: SoundboardSoundEntry | null): boolean {
		if (!entry?.url) return false;
		if (entry.url_expires_at === undefined) return true;
		return entry.url_expires_at - SoundboardServerClock.serverNow() > URL_REFRESH_MARGIN_MS;
	}

	reset(): void {
		this.generation += 1;
		this.guilds.clear();
		this.loadPromises.clear();
	}
}

const soundboardGuildSounds = new SoundboardGuildSounds();

ResettableStates.register(soundboardGuildSounds, () => soundboardGuildSounds.reset());

export default soundboardGuildSounds;
