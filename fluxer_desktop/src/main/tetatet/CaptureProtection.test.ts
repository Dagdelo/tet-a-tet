// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, it, type Mock, vi} from 'vitest';
import {CaptureProtectionService, isCaptureProtectionSupported, parseWindowsBuild} from './CaptureProtection';

function setup(supported = true) {
	const windows: Array<{isDestroyed: () => boolean; setContentProtection: Mock<(enabled: boolean) => void>}> = [];
	const persist = vi.fn();
	const onChange = vi.fn();
	const service = new CaptureProtectionService({
		supported,
		platform: 'win32',
		initialEnabled: false,
		persist,
		onChange,
		listWindows: () => windows,
	});
	const add = (destroyed = false) => {
		const window = {isDestroyed: () => destroyed, setContentProtection: vi.fn<(enabled: boolean) => void>()};
		windows.push(window);
		return window;
	};
	return {service, add, persist, onChange};
}

describe('capture protection', () => {
	it('parses builds and checks platform support', () => {
		expect(parseWindowsBuild('10.0.26200')).toBe(26200);
		expect(parseWindowsBuild('garbage')).toBeNull();
		expect(parseWindowsBuild('10.0.19041bad')).toBeNull();
		for (const [platform, build, expected] of [
			['win32', 19040, false],
			['win32', 19041, true],
			['win32', null, false],
			['darwin', null, true],
			['linux', 20000, false],
		] as const)
			expect(isCaptureProtectionSupported(platform, build)).toBe(expected);
	});
	it('protects existing and future windows, persists, and keeps pins on disable', () => {
		const {service, add, persist, onChange} = setup();
		const first = add();
		const pinned = add();
		service.attachWindow(first);
		expect(first.setContentProtection).not.toHaveBeenCalled();
		service.setEnabled(true);
		expect(first.setContentProtection).toHaveBeenCalledWith(true);
		expect(persist).toHaveBeenCalledWith(true);
		expect(onChange).toHaveBeenCalledTimes(1);
		const future = add();
		service.attachWindow(future);
		expect(future.setContentProtection).toHaveBeenCalledWith(true);
		service.pinWindow(pinned);
		pinned.setContentProtection.mockClear();
		service.setEnabled(false);
		expect(first.setContentProtection).toHaveBeenLastCalledWith(false);
		expect(pinned.setContentProtection).not.toHaveBeenCalled();
		expect(persist).toHaveBeenLastCalledWith(false);
	});
	it('counts holds, releases idempotently, and emits only changes', () => {
		const {service, add, onChange, persist} = setup();
		const window = add();
		service.setEnabled(false);
		expect(onChange).not.toHaveBeenCalled();
		expect(persist).not.toHaveBeenCalled();
		const release = service.hold('first');
		expect(service.getState()).toMatchObject({forced: true, active: true});
		const release2 = service.hold('second');
		expect(onChange).toHaveBeenCalledTimes(1);
		release();
		release();
		expect(service.isActive()).toBe(true);
		expect(onChange).toHaveBeenCalledTimes(1);
		release2();
		expect(service.getState()).toMatchObject({forced: false, active: false});
		expect(window.setContentProtection.mock.calls).toEqual([[true], [false]]);
		expect(onChange).toHaveBeenCalledTimes(2);
	});
	it('does not apply unsupported state, but still pins', () => {
		const {service, add} = setup(false);
		const window = add();
		service.setEnabled(true);
		const release = service.hold('test');
		service.attachWindow(window);
		expect(window.setContentProtection).not.toHaveBeenCalled();
		service.pinWindow(window);
		expect(window.setContentProtection).toHaveBeenCalledWith(true);
		release();
	});
	it('skips destroyed windows and isolates failures', () => {
		const {service, add} = setup();
		const destroyed = add(true);
		const broken = add();
		const healthy = add();
		broken.setContentProtection.mockImplementation(() => {
			throw new Error('broken');
		});
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		service.setEnabled(true);
		expect(destroyed.setContentProtection).not.toHaveBeenCalled();
		expect(healthy.setContentProtection).toHaveBeenCalledWith(true);
		expect(log).toHaveBeenCalled();
		log.mockRestore();
	});
});
