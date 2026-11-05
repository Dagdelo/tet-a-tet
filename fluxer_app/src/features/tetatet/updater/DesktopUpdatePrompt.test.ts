// SPDX-License-Identifier: AGPL-3.0-or-later

import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({
	desktop: true,
	mobile: false,
	state: {
		visible: true,
		availableVersion: '1.4.0' as string | null,
		starting: false,
		later: () => {},
		updateNow: async () => {},
		openChangelog: () => {},
		refreshClock: () => {},
	},
}));

vi.mock('@lingui/core/macro', () => ({msg: (d: unknown) => d}));
vi.mock('@lingui/react/macro', () => ({
	useLingui: () => ({
		i18n: {
			_: (d: {message: string}, values: Record<string, unknown> = {}) =>
				d.message.replace(/\{(\w+)\}/g, (_match, key) => String(values[key])),
		},
	}),
}));
vi.mock('@app/features/app/state/ActiveInstanceProductName', () => ({getActiveInstanceProductName: () => 'tetatet'}));
vi.mock('@app/features/tetatet/updater/DesktopUpdatePromptState', () => ({default: h.state}));
vi.mock('@app/features/ui/state/MobileLayout', () => ({default: {isMobileLayout: () => h.mobile}}));
vi.mock('@app/features/ui/utils/NativeUtils', () => ({isDesktop: () => h.desktop}));
vi.mock('@app/features/ui/button/Button', () => ({
	ButtonVariant: {PRIMARY: 'primary', SECONDARY: 'secondary', GHOST: 'ghost'},
	Button: ({children, ...rest}: {children: ReactNode; 'data-flx': string}) =>
		createElement('button', {type: 'button', 'data-flx': rest['data-flx']}, children),
}));

const {DesktopUpdatePrompt} = await import('@app/features/tetatet/updater/DesktopUpdatePrompt');

function render(): string {
	return renderToStaticMarkup(createElement(DesktopUpdatePrompt));
}

describe('DesktopUpdatePrompt markup', () => {
	beforeEach(() => {
		h.desktop = true;
		h.mobile = false;
		h.state.visible = true;
		h.state.availableVersion = '1.4.0';
	});

	it('renders nothing in the browser', () => {
		h.desktop = false;
		expect(render()).toBe('');
	});

	it('shows the title, the version and the three actions with data-flx attributes', () => {
		const html = render();
		expect(html).toContain('A new version of tetatet is ready');
		expect(html).toContain('Version 1.4.0 is available.');
		for (const [flx, label] of [
			['update-now.click', 'Update now'],
			['later.click', 'Later'],
			['whats-new.click', 'What&#x27;s new'],
		]) {
			expect(html).toContain(`data-flx="tetatet.updater.desktop-update-prompt.${flx}"`);
			expect(html).toContain(label);
		}
	});

	it('names the card by its title and announces politely', () => {
		const html = render();
		expect(html).toMatch(/<section[^>]*aria-labelledby="([^"]+)"/);
		const id = /aria-labelledby="([^"]+)"/.exec(html)?.[1] ?? '';
		expect(html).toContain(`id="${id}"`);
		expect(html).toMatch(/role="status"[^>]*aria-live="polite"|aria-live="polite"[^>]*role="status"/);
	});

	it('keeps an empty live region, and no card, while hidden', () => {
		h.state.visible = false;
		const html = render();
		expect(html).toContain('aria-live="polite"');
		expect(html).not.toContain('<section');
		expect(html).not.toContain('Update now');
	});

	it('leaves out the version line when the shell did not report one', () => {
		h.state.availableVersion = null;
		expect(render()).not.toContain('Version ');
	});
});
