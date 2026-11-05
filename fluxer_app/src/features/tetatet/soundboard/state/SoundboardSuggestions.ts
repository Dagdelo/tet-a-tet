// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	approveGuildSuggestion,
	fetchGuildSuggestions,
	fetchMyGuildSuggestions,
	rejectGuildSuggestion,
	withdrawGuildSuggestion,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import SoundboardGuildSounds from '@app/features/tetatet/soundboard/state/SoundboardGuildSounds';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import Users from '@app/features/user/state/Users';
import type {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {
	SoundboardSuggestionApproveRequest,
	SoundboardSuggestionEntry,
	SoundboardSuggestionListResponse,
	SoundboardSuggestionRejectRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {makeAutoObservable, runInAction} from 'mobx';

const logger = new Logger('SoundboardSuggestions');

const URL_REFRESH_MARGIN_MS = 30_000;

export type SoundboardSuggestionList = 'pending' | 'mine';

export interface SoundboardSuggestionListState {
	entries: Array<SoundboardSuggestionEntry>;
	loaded: boolean;
	loading: boolean;
	error: string | null;
}

interface GuildSuggestionState {
	pending: SoundboardSuggestionListState;
	mine: SoundboardSuggestionListState;
}

function emptyList(): SoundboardSuggestionListState {
	return {entries: [], loaded: false, loading: false, error: null};
}

const EMPTY_LIST: SoundboardSuggestionListState = Object.freeze({
	entries: [],
	loaded: false,
	loading: false,
	error: null,
}) as SoundboardSuggestionListState;

const FETCHERS: Record<SoundboardSuggestionList, (guildId: string) => Promise<SoundboardSuggestionListResponse>> = {
	pending: fetchGuildSuggestions,
	mine: fetchMyGuildSuggestions,
};

class SoundboardSuggestions {
	private guilds = new Map<string, GuildSuggestionState>();
	private loadPromises = new Map<string, Promise<void>>();
	private generation = 0;

	constructor() {
		makeAutoObservable<SoundboardSuggestions, 'loadPromises' | 'generation'>(
			this,
			{loadPromises: false, generation: false},
			{autoBind: true},
		);
	}

	get(guildId: string, list: SoundboardSuggestionList): SoundboardSuggestionListState {
		return this.guilds.get(guildId)?.[list] ?? EMPTY_LIST;
	}

	private ensure(guildId: string): GuildSuggestionState {
		let state = this.guilds.get(guildId);
		if (!state) {
			this.guilds.set(guildId, {pending: emptyList(), mine: emptyList()});
			state = this.guilds.get(guildId)!;
		}
		return state;
	}

	loadPending(guildId: string, opts?: {force?: boolean}): Promise<void> {
		return this.load(guildId, 'pending', opts);
	}

	loadMine(guildId: string, opts?: {force?: boolean}): Promise<void> {
		return this.load(guildId, 'mine', opts);
	}

	private async load(guildId: string, list: SoundboardSuggestionList, opts?: {force?: boolean}): Promise<void> {
		const key = `${list}:${guildId}`;
		const inFlight = this.loadPromises.get(key);
		if (inFlight) return inFlight;
		if (this.get(guildId, list).loaded && !opts?.force) return;
		const generation = this.generation;
		let request!: Promise<void>;
		request = (async () => {
			runInAction(() => {
				this.ensure(guildId)[list].loading = true;
			});
			try {
				const response = await FETCHERS[list](guildId);
				if (generation !== this.generation) return;
				Users.cacheUsers(response.users);
				runInAction(() => {
					const state = this.ensure(guildId)[list];
					state.entries = response.suggestions;
					state.loaded = true;
					state.error = null;
				});
			} catch (error) {
				if (generation !== this.generation) return;
				const status = (error as {status?: unknown} | null)?.status;
				logger.warn('Failed to load sound suggestions', {
					list,
					status: typeof status === 'number' ? status : undefined,
				});
				runInAction(() => {
					this.ensure(guildId)[list].error = 'load_failed';
				});
			} finally {
				if (generation === this.generation) {
					runInAction(() => {
						this.ensure(guildId)[list].loading = false;
					});
					if (this.loadPromises.get(key) === request) this.loadPromises.delete(key);
				}
			}
		})();
		this.loadPromises.set(key, request);
		return request;
	}

	async approve(
		guildId: string,
		soundId: string,
		req: SoundboardSuggestionApproveRequest = {},
	): Promise<SoundboardSoundEntry> {
		const sound = await approveGuildSuggestion(guildId, soundId, req);
		runInAction(() => {
			this.removeFrom(guildId, 'pending', soundId);
			SoundboardGuildSounds.upsert(guildId, sound);
		});
		return sound;
	}

	async reject(guildId: string, soundId: string, req: SoundboardSuggestionRejectRequest = {}): Promise<void> {
		await rejectGuildSuggestion(guildId, soundId, req);
		this.removeFrom(guildId, 'pending', soundId);
	}

	async withdraw(guildId: string, soundId: string): Promise<SoundboardSuggestionEntry> {
		const entry = await withdrawGuildSuggestion(guildId, soundId);
		runInAction(() => {
			this.removeFrom(guildId, 'pending', soundId);
			this.addMine(guildId, entry);
		});
		return entry;
	}

	addMine(guildId: string, entry: SoundboardSuggestionEntry): void {
		const state = this.ensure(guildId).mine;
		if (state.entries.some((item) => item.sound.id === entry.sound.id)) {
			state.entries = state.entries.map((item) => (item.sound.id === entry.sound.id ? entry : item));
		} else {
			state.entries = [entry, ...state.entries];
		}
	}

	private removeFrom(guildId: string, list: SoundboardSuggestionList, soundId: string): void {
		const state = this.guilds.get(guildId)?.[list];
		if (!state) return;
		state.entries = state.entries.filter((item) => item.sound.id !== soundId);
	}

	pendingCount(guildId: string): number {
		return this.get(guildId, 'pending').entries.length;
	}

	async urlFor(guildId: string, soundId: string, list: SoundboardSuggestionList = 'pending'): Promise<string | null> {
		if (!this.isUrlFresh(this.find(guildId, list, soundId))) {
			await this.load(guildId, list, {force: true});
		}
		const sound = this.find(guildId, list, soundId);
		return sound?.url && this.isUrlFresh(sound) ? sound.url : null;
	}

	private find(guildId: string, list: SoundboardSuggestionList, soundId: string): SoundboardSoundEntry | null {
		return this.get(guildId, list).entries.find((item) => item.sound.id === soundId)?.sound ?? null;
	}

	private isUrlFresh(sound: SoundboardSoundEntry | null): boolean {
		if (!sound?.url) return false;
		if (sound.url_expires_at === undefined) return true;
		return sound.url_expires_at - SoundboardServerClock.serverNow() > URL_REFRESH_MARGIN_MS;
	}

	reset(): void {
		this.generation += 1;
		this.guilds.clear();
		this.loadPromises.clear();
	}
}

const soundboardSuggestions = new SoundboardSuggestions();

ResettableStates.register(soundboardSuggestions, () => soundboardSuggestions.reset());

export default soundboardSuggestions;
