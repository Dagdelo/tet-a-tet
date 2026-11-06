// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {
	addSoundboardFavorite,
	removeSoundboardFavorite,
	setSoundboardPins,
	toSoundboardError,
	updateSoundboardSettings,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {
	SOUNDBOARD_FAVORITES_FULL_ERROR_DESCRIPTOR,
	SOUNDBOARD_PIN_NOT_ALLOWED_ERROR_DESCRIPTOR,
	SOUNDBOARD_PINS_FULL_ERROR_DESCRIPTOR,
	SOUNDBOARD_USER_SETTINGS_SAVE_ERROR_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {
	SOUNDBOARD_DEFAULT_VOLUME,
	SOUNDBOARD_MAX_PINS,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {
	SoundboardMeResponse,
	SoundboardPinScope,
	SoundboardPinsUpdateResponse,
	SoundboardSoundEntry,
	SoundboardSoundRef,
	SoundboardUserState as SoundboardUserStateSnapshot,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {MessageDescriptor} from '@lingui/core';
import {i18n} from '@lingui/core';
import {makeAutoObservable, runInAction} from 'mobx';

const VOLUME_DEBOUNCE_MS = 400;

type PinSlots = Array<SoundboardSoundRef | null>;

const NO_PINS: PinSlots = [];

function toastError(descriptor: MessageDescriptor): void {
	ToastCommands.createToast({type: 'error', children: i18n._(descriptor)});
}

function descriptorForError(error: unknown): MessageDescriptor {
	switch (toSoundboardError(error).code) {
		case SoundboardErrorCodes.MAX_FAVORITES:
			return SOUNDBOARD_FAVORITES_FULL_ERROR_DESCRIPTOR;
		case SoundboardErrorCodes.INVALID_PIN:
			return SOUNDBOARD_PIN_NOT_ALLOWED_ERROR_DESCRIPTOR;
		case SoundboardErrorCodes.STATE_BUSY:
			return TRY_AGAIN_IN_A_MOMENT_DESCRIPTOR;
		default:
			return SOUNDBOARD_USER_SETTINGS_SAVE_ERROR_DESCRIPTOR;
	}
}

class SoundboardUserState {
	favorites: Array<SoundboardSoundEntry> = [];
	pins = new Map<string, PinSlots>();
	pinVersion = new Map<string, number>();
	pinsResync = 0;
	volume: number = SOUNDBOARD_DEFAULT_VOLUME;
	epoch: string | null = null;
	revision = -1;
	loaded = false;

	private serverVolume: number = SOUNDBOARD_DEFAULT_VOLUME;
	private latestVolume: number | null = null;
	private queuedVolume: number | null = null;
	private volumeInFlight = false;
	private volumeTimer: ReturnType<typeof setTimeout> | null = null;
	private refetch: (() => Promise<unknown>) | null = null;
	private refetchInFlight = false;
	private serverPins = new Map<string, PinSlots>();
	private pinsDesired = new Map<string, PinSlots>();
	private pinsDrain = new Map<string, Promise<void>>();
	private pinsResyncMarks = new Set<string>();
	private session = 0;

	constructor() {
		makeAutoObservable<
			SoundboardUserState,
			| 'serverVolume'
			| 'latestVolume'
			| 'queuedVolume'
			| 'volumeInFlight'
			| 'volumeTimer'
			| 'refetch'
			| 'refetchInFlight'
			| 'serverPins'
			| 'pinsDesired'
			| 'pinsDrain'
			| 'pinsResyncMarks'
			| 'session'
		>(
			this,
			{
				serverVolume: false,
				latestVolume: false,
				queuedVolume: false,
				volumeInFlight: false,
				volumeTimer: false,
				refetch: false,
				refetchInFlight: false,
				serverPins: false,
				pinsDesired: false,
				pinsDrain: false,
				pinsResyncMarks: false,
				session: false,
			},
			{autoBind: true},
		);
	}

	get favoriteIds(): Set<string> {
		return new Set(this.favorites.map((entry) => entry.id));
	}

	isFavorite(id: string): boolean {
		return this.favoriteIds.has(id);
	}

	setRefetch(fn: (() => Promise<unknown>) | null): void {
		this.refetch = fn;
	}

	private isVolumePending(): boolean {
		return this.volumeTimer !== null || this.volumeInFlight || this.queuedVolume !== null;
	}

	pinsFor(scope: string): PinSlots {
		return this.pins.get(scope) ?? NO_PINS;
	}

	pinsKnown(scope: string): boolean {
		return this.pinVersion.has(scope);
	}

	applyScopePins(scope: SoundboardPinScope, slots: PinSlots, version: number): void {
		if (version < (this.pinVersion.get(scope) ?? 0)) return;
		if (this.pinsDesired.has(scope) || this.pinsDrain.has(scope)) {
			this.pinsResyncMarks.add(scope);
			return;
		}
		this.pins.set(scope, slots);
		this.serverPins.set(scope, slots);
		this.pinVersion.set(scope, version);
	}

	private apply(fields: {favorites: Array<SoundboardSoundEntry>; volume: number}): void {
		this.favorites = fields.favorites;
		this.serverVolume = fields.volume;
		if (!this.isVolumePending()) this.volume = fields.volume;
		this.loaded = true;
	}

	applyMe(me: SoundboardMeResponse): void {
		if (me.revision === undefined) {
			if (this.epoch !== null) return;
			this.apply(me);
			return;
		}
		const epoch = me.epoch ?? '';
		if (epoch !== this.epoch) {
			this.apply(me);
			this.epoch = epoch;
			this.revision = me.revision;
			return;
		}
		if (me.revision >= this.revision) {
			this.apply(me);
			this.revision = me.revision;
		}
	}

	applyState(state: SoundboardUserStateSnapshot): void {
		if (this.epoch === null) {
			this.apply(state);
			this.epoch = state.epoch;
			this.revision = state.revision;
			return;
		}
		if (state.epoch === this.epoch) {
			if (state.revision >= this.revision) {
				this.apply(state);
				this.revision = state.revision;
			}
			return;
		}
		this.triggerRefetch();
	}

	private triggerRefetch(): void {
		if (this.refetchInFlight || this.refetch === null) return;
		const session = this.session;
		this.refetchInFlight = true;
		void Promise.resolve(this.refetch()).finally(() => {
			if (this.session === session) this.refetchInFlight = false;
		});
	}

	private async write(request: () => Promise<SoundboardUserStateSnapshot>): Promise<void> {
		const session = this.session;
		try {
			const state = await request();
			if (this.session !== session) return;
			runInAction(() => this.applyState(state));
		} catch (error) {
			if (this.session !== session) return;
			toastError(descriptorForError(error));
		}
	}

	async toggleFavorite(entry: SoundboardSoundEntry): Promise<void> {
		const remove = this.isFavorite(entry.id);
		await this.write(() => (remove ? removeSoundboardFavorite(entry.id) : addSoundboardFavorite(entry.id)));
	}

	private setDesiredPins(scope: SoundboardPinScope, slots: PinSlots): Promise<void> {
		this.pins.set(scope, slots);
		this.pinsDesired.set(scope, slots);
		let drain = this.pinsDrain.get(scope);
		if (drain === undefined) {
			const started: Promise<void> = this.drainPins(scope).finally(() => {
				if (this.pinsDrain.get(scope) === started) this.pinsDrain.delete(scope);
			});
			this.pinsDrain.set(scope, started);
			drain = started;
		}
		return drain;
	}

	private async drainPins(scope: SoundboardPinScope): Promise<void> {
		const session = this.session;
		while (this.pinsDesired.has(scope)) {
			const sending = this.pinsDesired.get(scope) as PinSlots;
			let response: SoundboardPinsUpdateResponse | null = null;
			let failure: unknown = null;
			try {
				response = await setSoundboardPins(scope, sending);
			} catch (error) {
				failure = error;
			}
			if (this.session !== session) return;
			const newer = runInAction(() => {
				const hasNewer = this.pinsDesired.get(scope) !== sending;
				if (!hasNewer) this.pinsDesired.delete(scope);
				if (response !== null) {
					this.applyState(response);
					this.serverPins.set(scope, response.slots);
					this.pinVersion.set(scope, Math.max(this.pinVersion.get(scope) ?? 0, response.pin_version));
					if (!hasNewer) this.pins.set(scope, response.slots);
				} else if (!hasNewer) {
					this.pins.set(scope, this.serverPins.get(scope) ?? NO_PINS);
					toastError(descriptorForError(failure));
				}
				if (!hasNewer && this.pinsResyncMarks.delete(scope)) this.pinsResync += 1;
				return hasNewer;
			});
			if (!newer) return;
		}
	}

	async pin(scope: SoundboardPinScope, ref: SoundboardSoundRef): Promise<void> {
		if (!this.pinsKnown(scope)) return;
		const current = this.pinsFor(scope);
		if (current.some((slot) => slot?.id === ref.id)) return;
		const slots = [...current];
		const free = slots.indexOf(null);
		if (free >= 0) {
			slots[free] = ref;
		} else if (slots.length < SOUNDBOARD_MAX_PINS) {
			slots.push(ref);
		} else {
			toastError(SOUNDBOARD_PINS_FULL_ERROR_DESCRIPTOR);
			return;
		}
		await this.setDesiredPins(scope, slots);
	}

	async unpin(scope: SoundboardPinScope, index: number): Promise<void> {
		if (!this.pinsKnown(scope)) return;
		const current = this.pinsFor(scope);
		if (index < 0 || index >= current.length) return;
		const slots = [...current];
		slots[index] = null;
		await this.setDesiredPins(scope, slots);
	}

	async movePin(scope: SoundboardPinScope, index: number, delta: number): Promise<void> {
		if (!this.pinsKnown(scope)) return;
		const current = this.pinsFor(scope);
		const target = index + delta;
		if (index < 0 || index >= current.length || target < 0 || target >= current.length) return;
		const slots = [...current];
		const moved = slots[index] ?? null;
		slots[index] = slots[target] ?? null;
		slots[target] = moved;
		await this.setDesiredPins(scope, slots);
	}

	setVolume(value: number): void {
		this.volume = value;
		this.latestVolume = value;
		if (this.volumeTimer !== null) clearTimeout(this.volumeTimer);
		this.volumeTimer = setTimeout(() => {
			this.volumeTimer = null;
			this.volumeDue();
		}, VOLUME_DEBOUNCE_MS);
	}

	private volumeDue(): void {
		const value = this.latestVolume;
		if (value === null) return;
		if (this.volumeInFlight) {
			this.queuedVolume = value;
			return;
		}
		void this.sendVolume(value);
	}

	private async sendVolume(value: number): Promise<void> {
		const session = this.session;
		this.volumeInFlight = true;
		let state: SoundboardUserStateSnapshot | null = null;
		let failure: unknown = null;
		try {
			state = await updateSoundboardSettings({volume: value});
		} catch (error) {
			failure = error;
		}
		if (this.session !== session) return;
		runInAction(() => {
			this.volumeInFlight = false;
			const queued = this.queuedVolume;
			if (state !== null) this.applyState(state);
			if (queued !== null) {
				this.queuedVolume = null;
				void this.sendVolume(queued);
				return;
			}
			if (this.volumeTimer !== null) return;
			if (state !== null) {
				this.serverVolume = value;
				return;
			}
			this.volume = this.serverVolume;
			toastError(descriptorForError(failure));
		});
	}

	reset(): void {
		this.session++;
		if (this.volumeTimer !== null) clearTimeout(this.volumeTimer);
		this.volumeTimer = null;
		this.favorites = [];
		this.pins.clear();
		this.pinVersion.clear();
		this.pinsResync = 0;
		this.serverPins.clear();
		this.pinsDesired.clear();
		this.pinsDrain.clear();
		this.pinsResyncMarks.clear();
		this.volume = SOUNDBOARD_DEFAULT_VOLUME;
		this.serverVolume = SOUNDBOARD_DEFAULT_VOLUME;
		this.latestVolume = null;
		this.queuedVolume = null;
		this.volumeInFlight = false;
		this.epoch = null;
		this.revision = -1;
		this.loaded = false;
		this.refetchInFlight = false;
	}
}

const soundboardUserState = new SoundboardUserState();

ResettableStates.register(soundboardUserState, () => soundboardUserState.reset());

export default soundboardUserState;
