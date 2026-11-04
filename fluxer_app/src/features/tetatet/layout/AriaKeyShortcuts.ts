// SPDX-License-Identifier: AGPL-3.0-or-later

interface ShortcutCombo {
	key: string;
	ctrl?: boolean;
	ctrlOrMeta?: boolean;
	meta?: boolean;
	alt?: boolean;
	shift?: boolean;
}

function comboToAria(combo: ShortcutCombo, isMac: boolean): string {
	const parts: Array<string> = [];
	if (combo.ctrl || (combo.ctrlOrMeta && !isMac)) parts.push('Control');
	if (combo.meta || (combo.ctrlOrMeta && isMac)) parts.push('Meta');
	if (combo.alt) parts.push('Alt');
	if (combo.shift) parts.push('Shift');
	parts.push(combo.key.length === 1 ? combo.key.toUpperCase() : combo.key);
	return parts.join('+');
}

/** The `aria-keyshortcuts` value for the active bindings of a command, or undefined when it has none. */
export function comboListToAriaKeyShortcuts(combos: ReadonlyArray<ShortcutCombo>, isMac: boolean): string | undefined {
	if (combos.length === 0) return undefined;
	return combos.map((combo) => comboToAria(combo, isMac)).join(' ');
}
