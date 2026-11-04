// SPDX-License-Identifier: AGPL-3.0-or-later

import {DirectMessageStripView, type StripRow} from '@app/features/tetatet/layout/DirectMessageStripView';
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/tetatet/layout/DmListToggle', () => ({
	DmListToggle: ({expanded}: {expanded: boolean}) =>
		createElement('button', {
			type: 'button',
			'data-toggle': 'true',
			'aria-expanded': expanded,
			'aria-label': 'Expand conversations',
		}),
}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({
	Tooltip: ({children, text}: {children: ReactNode; text: string}) =>
		createElement('span', {'data-tooltip': text}, children),
}));

function row(overrides: Partial<StripRow> & Pick<StripRow, 'id' | 'name'>): StripRow {
	return {selected: false, unread: false, mention: false, avatar: null, onSelect: vi.fn(), ...overrides};
}

function render(rows: ReadonlyArray<StripRow>): string {
	return renderToStaticMarkup(
		createElement(DirectMessageStripView, {label: 'Conversations', unreadLabel: 'unread', rows}),
	);
}

describe('DirectMessageStripView', () => {
	it('is a named navigation landmark with the collapsed toggle', () => {
		const html = render([]);
		expect(html).toContain('<nav');
		expect(html).toContain('aria-label="Conversations"');
		expect(html).toContain('aria-label="Expand conversations"');
		expect(html).toContain('aria-expanded="false"');
	});

	it('renders one named button per conversation with a tooltip and no native title', () => {
		const html = render([row({id: '1', name: 'Maria'}), row({id: '2', name: 'Henrique'})]);
		expect(html).toContain('aria-label="Maria"');
		expect(html).toContain('aria-label="Henrique"');
		expect(html).toContain('data-tooltip="Maria"');
		expect(html).not.toContain('title=');
		expect(html.match(/<button/g)).toHaveLength(3);
	});

	it('marks the selected row and shows the unread dot with the unread name', () => {
		const html = render([row({id: '1', name: 'Maria', selected: true}), row({id: '2', name: 'Célia', unread: true})]);
		expect(html.match(/aria-current="page"/g)).toHaveLength(1);
		expect(html).toContain('aria-label="Célia, unread"');
		expect(html.match(/data-unread-dot/g)).toHaveLength(1);
	});
});
