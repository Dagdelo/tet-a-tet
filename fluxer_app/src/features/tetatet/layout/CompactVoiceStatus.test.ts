// SPDX-License-Identifier: AGPL-3.0-or-later

import {getCompactVoiceState} from '@app/features/tetatet/layout/CompactVoiceState';
import {createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const engine = vi.hoisted(() => ({
	connecting: false,
	connected: false,
	connectFailed: false,
	currentLatency: null as number | null,
	latencyHistory: [] as Array<number>,
	disconnectFromVoiceChannel: async () => {},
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
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({
	default: engine,
	useMediaEngineVersion: () => 0,
}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({
	Tooltip: ({children, text}: {children: ReactNode; text: string}) =>
		createElement('span', {'data-tooltip': text}, children),
}));
vi.mock('@app/features/voice/components/SignalStrengthIcon', () => ({
	SignalStrengthIcon: () => createElement('i', {'data-signal': 'true'}),
}));
vi.mock('@app/features/voice/components/VoiceConnectionStatus', () => ({
	VoiceConnectionStatus: () => createElement('div', {'data-full-status': 'true'}),
}));
vi.mock('@app/features/tetatet/layout/CompactCallMenu', () => ({
	CompactCallMenu: () => createElement('button', {type: 'button', 'aria-label': 'Call menu'}),
}));
vi.mock('@app/features/voice/utils/VoiceMessageDescriptors', () => ({
	VOICE_DISCONNECT_DESCRIPTOR: {message: 'Disconnect'},
	VOICE_IN_CHAT_DESCRIPTOR: {message: 'In voice chat'},
}));

const {CompactVoiceStatus} = await import('@app/features/tetatet/layout/CompactVoiceStatus');

const render = () => renderToStaticMarkup(createElement(CompactVoiceStatus));

beforeEach(() => {
	Object.assign(engine, {connecting: false, connected: false, connectFailed: false, currentLatency: null});
});

describe('getCompactVoiceState', () => {
	it('uses the order of VoiceConnectionStatus', () => {
		expect(getCompactVoiceState({connecting: true, connected: true})).toBe('connecting');
		expect(getCompactVoiceState({connecting: true, connected: false})).toBe('connecting');
		expect(getCompactVoiceState({connecting: false, connected: true})).toBe('connected');
		expect(getCompactVoiceState({connecting: false, connected: false})).toBe('disconnected');
	});
});

describe('CompactVoiceStatus', () => {
	it('names the connected state and shows the ping', () => {
		Object.assign(engine, {connected: true, currentLatency: 42});
		const html = render();
		expect(html).toContain('aria-label="In voice chat"');
		expect(html).toContain('data-state="connected"');
		expect(html).toContain('data-tooltip="Ping: 42ms"');
		expect(html).toContain('data-signal');
		expect(html).toContain('aria-label="Disconnect"');
		expect(html).toContain('aria-label="Call menu"');
	});

	it('names the connecting state and hides the latency', () => {
		Object.assign(engine, {connecting: true, connected: false, currentLatency: 42});
		const html = render();
		expect(html).toContain('aria-label="Connecting..."');
		expect(html).toContain('data-state="connecting"');
		expect(html).not.toContain('data-signal');
		expect(html).not.toContain('Ping');
	});

	it('names the disconnected state and hides the latency', () => {
		Object.assign(engine, {currentLatency: 42});
		const html = render();
		expect(html).toContain('aria-label="Disconnected"');
		expect(html).toContain('data-state="disconnected"');
		expect(html).not.toContain('data-signal');
		expect(html).toContain('aria-label="Disconnect"');
	});

	it('hands a failed attempt to the full status, which has retry and dismiss', () => {
		engine.connectFailed = true;
		expect(render()).toContain('data-full-status');
	});
});
