// SPDX-License-Identifier: AGPL-3.0-or-later

interface DropItemLike {
	kind: string;
	getAsFile(): File | null;
	webkitGetAsEntry?: () => {isDirectory: boolean} | null;
}

export interface DropDataLike {
	items?: ArrayLike<DropItemLike> | null;
	files?: ArrayLike<File> | null;
	types?: ReadonlyArray<string> | null;
}

export function dragCarriesFiles(data: DropDataLike | null | undefined): boolean {
	return Array.from(data?.types ?? []).includes('Files');
}

/**
 * Returns the first real file in a drop. Text, links and folders are skipped, and any further files are
 * ignored. The result goes through the same validation as a file chosen with the button.
 */
export function pickDroppedFile(data: DropDataLike | null | undefined): File | null {
	if (!data) return null;
	const items = data.items;
	if (items && items.length > 0) {
		for (let i = 0; i < items.length; i++) {
			const item = items[i]!;
			if (item.kind !== 'file') continue;
			if (item.webkitGetAsEntry?.()?.isDirectory) continue;
			const file = item.getAsFile();
			if (file) return file;
		}
		return null;
	}
	const files = data.files;
	return files && files.length > 0 ? (files[0] ?? null) : null;
}
