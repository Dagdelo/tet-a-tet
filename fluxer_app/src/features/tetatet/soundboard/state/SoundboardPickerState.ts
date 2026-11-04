// SPDX-License-Identifier: AGPL-3.0-or-later

import {makeAutoObservable} from 'mobx';

class SoundboardPickerState {
	personalAllowed = true;
	missingPermission = false;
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

export default new SoundboardPickerState();
