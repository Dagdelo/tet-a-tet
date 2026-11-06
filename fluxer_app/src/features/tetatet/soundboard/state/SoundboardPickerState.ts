// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {makeAutoObservable} from 'mobx';

class SoundboardPickerState {
	personalAllowed = true;
	missingPermission = false;
	localRecent = new Map<string, number>();
	private generation = 0;

	constructor() {
		makeAutoObservable<this, 'generation'>(this, {generation: false}, {autoBind: true});
	}

	begin(): number {
		this.generation += 1;
		this.personalAllowed = true;
		this.missingPermission = false;
		return this.generation;
	}

	invalidate(): void {
		this.generation += 1;
		this.localRecent.clear();
	}

	reset(): void {
		this.invalidate();
		this.personalAllowed = true;
		this.missingPermission = false;
	}

	noteLocalPlay(soundId: string, serverNowMs: number): void {
		const previous = this.localRecent.get(soundId);
		if (previous === undefined || previous < serverNowMs) this.localRecent.set(soundId, serverNowMs);
	}

	isCurrent(token: number): boolean {
		return token === this.generation;
	}

	disablePersonal(): void {
		this.personalAllowed = false;
	}

	setPersonalAllowed(token: number, value: boolean): void {
		if (token === this.generation) this.personalAllowed = value;
	}

	setMissingPermission(token: number, value: boolean): void {
		if (token === this.generation) this.missingPermission = value;
	}
}

const soundboardPickerState = new SoundboardPickerState();

ResettableStates.register(soundboardPickerState, () => soundboardPickerState.reset());

export default soundboardPickerState;
