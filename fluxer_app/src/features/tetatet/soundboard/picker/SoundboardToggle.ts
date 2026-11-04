// SPDX-License-Identifier: AGPL-3.0-or-later

import {ComponentBus} from '@app/features/platform/utils/ComponentBus';
import {toggleSoundboardPickerPopout} from '@app/features/tetatet/soundboard/picker/SoundboardPickerPopout';
import type {PopoutPosition} from '@app/features/ui/popover';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {observable, runInAction} from 'mobx';

const anchors = observable.array<HTMLElement>([], {deep: false});
const placements = new WeakMap<HTMLElement, PopoutPosition>();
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

export function toggleSoundboardPicker(origin?: HTMLElement | null): void {
	if (anchors.length === 0) return;
	if (MobileLayout.isMobileLayout()) {
		setSoundboardSheetOpen(!sheetState.isOpen);
		return;
	}
	const target = origin && anchors.includes(origin) ? origin : anchors[anchors.length - 1];
	const position = placements.get(target);
	if (position) toggleSoundboardPickerPopout(target, position);
	else toggleSoundboardPickerPopout(target);
}

function onSoundboardToggle(): void {
	toggleSoundboardPicker();
}

export function registerSoundboardAnchor(element: HTMLElement, position?: PopoutPosition): () => void {
	if (position) placements.set(element, position);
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
