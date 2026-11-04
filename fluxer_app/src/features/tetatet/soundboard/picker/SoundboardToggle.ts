// SPDX-License-Identifier: AGPL-3.0-or-later

import {ComponentBus} from '@app/features/platform/utils/ComponentBus';
import {toggleSoundboardPickerPopout} from '@app/features/tetatet/soundboard/picker/SoundboardPickerPopout';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {observable, runInAction} from 'mobx';

const anchors = observable.array<HTMLElement>([], {deep: false});
const sheetState = observable({isOpen: false});

let unsubscribe: (() => void) | null = null;

export function isSoundboardSheetOpen(): boolean {
	return sheetState.isOpen;
}

export function setSoundboardSheetOpen(isOpen: boolean): void {
	runInAction(() => {
		sheetState.isOpen = isOpen;
	});
}

export function isSoundboardAnchor(element: HTMLElement | null): boolean {
	return element !== null && anchors.length > 0 && anchors[anchors.length - 1] === element;
}

export function toggleSoundboardPicker(): void {
	if (anchors.length === 0) return;
	if (MobileLayout.isMobileLayout()) {
		setSoundboardSheetOpen(!sheetState.isOpen);
		return;
	}
	toggleSoundboardPickerPopout(anchors[anchors.length - 1]);
}

function onSoundboardToggle(): void {
	toggleSoundboardPicker();
}

export function registerSoundboardAnchor(element: HTMLElement): () => void {
	runInAction(() => {
		anchors.push(element);
	});
	if (anchors.length === 1) {
		unsubscribe = ComponentBus.subscribe('SOUNDBOARD_TOGGLE', onSoundboardToggle);
	}
	let removed = false;
	return () => {
		if (removed) return;
		removed = true;
		runInAction(() => {
			const index = anchors.lastIndexOf(element);
			if (index !== -1) anchors.splice(index, 1);
		});
		if (anchors.length === 0) {
			unsubscribe?.();
			unsubscribe = null;
			setSoundboardSheetOpen(false);
		}
	};
}
