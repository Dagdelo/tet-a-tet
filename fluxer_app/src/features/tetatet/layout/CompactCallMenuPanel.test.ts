// SPDX-License-Identifier: AGPL-3.0-or-later

import {CompactCallMenuPanel} from '@app/features/tetatet/layout/CompactCallMenuPanel';
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/platform/components/router/RouterReact', () => ({
	Link: ({to, children, ...rest}: {to: string; children: ReactNode}) =>
		createElement('a', {href: to, ...rest}, children),
}));

describe('CompactCallMenuPanel', () => {
	// The call is in DM 555 while the user reads another conversation: the panel still points at the call.
	const html = renderToStaticMarkup(
		createElement(CompactCallMenuPanel, {
			label: 'Call controls',
			jumpLabel: 'Jump to Maria',
			route: '/channels/@me/555',
			controls: createElement('button', {id: 'mute', type: 'button'}, 'participant controls'),
			details: createElement('div', {id: 'details'}, 'connection details'),
			onNavigate: vi.fn(),
		}),
	);

	it('is a named dialog', () => {
		expect(html).toContain('role="dialog"');
		expect(html).toContain('aria-label="Call controls"');
	});

	it('links back to the connected channel', () => {
		expect(html).toContain('href="/channels/@me/555"');
		expect(html).toContain('aria-label="Jump to Maria"');
	});

	it('holds the participant controls and the connection details', () => {
		expect(html).toContain('participant controls');
		expect(html).toContain('connection details');
	});
});
