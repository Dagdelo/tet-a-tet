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
	SoundboardSoundEntry,
	SoundboardSoundRef,
	SoundboardUserState as SoundboardUserStateSnapshot,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {MessageDescriptor} from '@lingui/core';
import {i18n} from '@lingui/core';
import {makeAutoObservable, runInAction} from 'mobx';

const VOLUME_DEBOUNCE_MS = 400;

type PinSlots = Array<SoundboardSoundRef | null>;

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
	pins: PinSlots = [];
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
	private serverPins: PinSlots = [];
	private pinsDesired: PinSlots | null = null;
	private pinsDrain: Promise<void> | null = null;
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

	private apply(fields: {favorites: Array<SoundboardSoundEntry>; pins: PinSlots; volume: number}): void {
		this.favorites = fields.favorites;
		this.serverPins = fields.pins;
		if (this.pinsDesired === null) this.pins = fields.pins;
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

	private setDesiredPins(slots: PinSlots): Promise<void> {
		this.pins = slots;
		this.pinsDesired = slots;
		if (this.pinsDrain === null) {
			const drain: Promise<void> = this.drainPins().finally(() => {
				if (this.pinsDrain === drain) this.pinsDrain = null;
			});
			this.pinsDrain = drain;
		}
		return this.pinsDrain;
	}

	private async drainPins(): Promise<void> {
		const session = this.session;
		while (this.pinsDesired !== null) {
			const sending = this.pinsDesired;
			let state: SoundboardUserStateSnapshot | null = null;
			let failure: unknown = null;
			try {
				state = await setSoundboardPins(sending);
			} catch (error) {
				failure = error;
			}
			if (this.session !== session) return;
			const newer = runInAction(() => {
				const hasNewer = this.pinsDesired !== sending;
				if (!hasNewer) this.pinsDesired = null;
				if (state !== null) {
					this.applyState(state);
				} else if (!hasNewer) {
					this.pins = this.serverPins;
					toastError(descriptorForError(failure));
				}
				return hasNewer;
			});
			if (!newer) return;
		}
	}

	async pin(ref: SoundboardSoundRef): Promise<void> {
		if (this.pins.some((slot) => slot?.id === ref.id)) return;
		const slots = [...this.pins];
		const free = slots.indexOf(null);
		if (free >= 0) {
			slots[free] = ref;
		} else if (slots.length < SOUNDBOARD_MAX_PINS) {
			slots.push(ref);
		} else {
			toastError(SOUNDBOARD_PINS_FULL_ERROR_DESCRIPTOR);
			return;
		}
		await this.setDesiredPins(slots);
	}

	async unpin(index: number): Promise<void> {
		if (index < 0 || index >= this.pins.length) return;
		const slots = [...this.pins];
		slots[index] = null;
		await this.setDesiredPins(slots);
	}

	async movePin(index: number, delta: number): Promise<void> {
		const target = index + delta;
		if (index < 0 || index >= this.pins.length || target < 0 || target >= this.pins.length) return;
		const slots = [...this.pins];
		const moved = slots[index] ?? null;
		slots[index] = slots[target] ?? null;
		slots[target] = moved;
		await this.setDesiredPins(slots);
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
		this.pins = [];
		this.serverPins = [];
		this.pinsDesired = null;
		this.pinsDrain = null;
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
