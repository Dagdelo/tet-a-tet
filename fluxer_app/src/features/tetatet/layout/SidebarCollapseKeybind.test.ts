// SPDX-License-Identifier: AGPL-3.0-or-later
// @vitest-environment happy-dom

import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';

vi.mock('@lingui/core/macro', () => ({
	msg: (descriptor: unknown) => descriptor,
	defineMessage: (descriptor: unknown) => descriptor,
	t: (descriptor: unknown) => descriptor,
	plural: () => '',
}));
vi.mock('@lingui/react/macro', () => ({
	Trans: () => null,
	useLingui: () => ({i18n: {_: (descriptor: unknown) => String(descriptor)}}),
}));
// These modules import files that wasm:codegen generates, and that needs Rust.
vi.mock('@app/features/messaging/utils/markdown/parser/MarkdownParserWasm', () => ({}));
vi.mock('@app/features/ui/components/AvatarStatusLayout', () => ({}));
vi.mock('@app/features/user/constants/UserProfileSurfaceGeometry', () => ({}));
vi.mock('@app/features/platform/utils/LibFluxcore', () => ({}));

interface ManagerInternals {
	routeSuspended: boolean;
	handlers: Map<string, (event: unknown) => void>;
	dispatchLocalShortcut: (entry: unknown, type: 'press' | 'release', event: KeyboardEvent) => boolean;
}

describe('Ctrl+\\ toggles the DM list', () => {
	beforeAll(() => {
		vi.stubEnv('BUILD_CHANNEL', 'development');
	});
	afterAll(() => {
		vi.unstubAllEnvs();
	});

	it('is a rebindable app command on Ctrl or Cmd plus backslash', async () => {
		const {default: Keybind} = await import('@app/features/input/state/InputKeybind');
		const entry = Keybind.getDefaultByAction('nav_toggle_dm_list');
		expect(entry?.combo).toEqual({key: '\\', ctrlOrMeta: true});
		expect(entry?.allowGlobal).toBeFalsy();
	});

	it('does not share its combo with another default command', async () => {
		const {default: Keybind} = await import('@app/features/input/state/InputKeybind');
		const same = Keybind.getDefaults().filter(
			(entry) => entry.combo.key === '\\' && !entry.combo.shift && !entry.combo.alt && entry.combo.ctrlOrMeta,
		);
		expect(same.map((entry) => entry.action)).toEqual(['nav_toggle_dm_list']);
	});

	it('keeps the composer opt-in and the other text fields excluded', async () => {
		const {default: Keybind} = await import('@app/features/input/state/InputKeybind');
		const entry = Keybind.getDefaultByAction('nav_toggle_dm_list');
		expect(entry?.ignoreWhileTyping).toBe(true);
		expect(entry?.editableFocusBehavior).toBe('allow');
	});

	it('keeps those flags and the active binding after a custom rebind', async () => {
		const {default: Keybind} = await import('@app/features/input/state/InputKeybind');
		Keybind.setPrimaryCustomKeybindCombo('nav_toggle_dm_list', {key: 'b', alt: true});
		const entry = Keybind.getByAction('nav_toggle_dm_list');
		expect(entry.combo).toMatchObject({key: 'b', alt: true});
		expect(entry.editableFocusBehavior).toBe('allow');
		expect(Keybind.getActiveCombosForAction('nav_toggle_dm_list')).toMatchObject([{key: 'b', alt: true}]);
		Keybind.removeCustomKeybindsForAction('nav_toggle_dm_list');
	});

	describe('key events', () => {
		const run = async (build: () => {target: HTMLElement; init?: KeyboardEventInit}): Promise<boolean> => {
			const {default: Keybind} = await import('@app/features/input/state/InputKeybind');
			const {default: KeybindManager} = await import('@app/features/app/keybindings/KeybindManager');
			const manager = KeybindManager as unknown as ManagerInternals;
			manager.routeSuspended = false;
			const entry = Keybind.getByAction('nav_toggle_dm_list');
			const handler = vi.fn();
			manager.handlers.set('nav_toggle_dm_list', handler);
			const {target, init} = build();
			document.body.appendChild(target);
			target.addEventListener('keydown', (event) => {
				manager.dispatchLocalShortcut(entry, 'press', event as KeyboardEvent);
			});
			target.dispatchEvent(
				new KeyboardEvent('keydown', {
					key: '\\',
					code: 'Backslash',
					ctrlKey: true,
					bubbles: true,
					cancelable: true,
					...init,
				}),
			);
			target.remove();
			return handler.mock.calls.length > 0;
		};
		const composer = () => {
			const textarea = document.createElement('textarea');
			textarea.setAttribute('data-channel-textarea', '');
			return textarea;
		};

		it('fires from the chat composer', async () => {
			expect(await run(() => ({target: composer()}))).toBe(true);
		});

		it('fires from a non-editable element', async () => {
			expect(await run(() => ({target: document.createElement('div')}))).toBe(true);
		});

		it('is ignored in other text fields', async () => {
			expect(await run(() => ({target: document.createElement('input')}))).toBe(false);
			expect(await run(() => ({target: document.createElement('textarea')}))).toBe(false);
		});

		it('is ignored during IME composition in the composer', async () => {
			expect(await run(() => ({target: composer(), init: {isComposing: true}}))).toBe(false);
			expect(await run(() => ({target: composer(), init: {keyCode: 229}}))).toBe(false);
		});
	});
}, 60_000);
