// SPDX-License-Identifier: AGPL-3.0-or-later

import type {CaptureProtectionState} from '../../common/tetatet/CaptureProtectionTypes';

export interface CaptureWindow {
	isDestroyed(): boolean;
	setContentProtection(enabled: boolean): void;
}

export function parseWindowsBuild(release: string): number | null {
	const field = release.split('.')[2];
	if (!field || !/^\d+$/.test(field)) return null;
	const build = Number(field);
	return Number.isSafeInteger(build) && build > 0 ? build : null;
}

export function isCaptureProtectionSupported(platform: string, build: number | null): boolean {
	return platform === 'darwin' || (platform === 'win32' && build !== null && build >= 19041);
}

interface Dependencies {
	supported: boolean;
	platform: string;
	initialEnabled: boolean;
	persist(enabled: boolean): void;
	listWindows(): Array<CaptureWindow>;
	onChange(state: CaptureProtectionState): void;
}

export class CaptureProtectionService {
	private enabled: boolean;
	private holds = 0;
	private pinned = new WeakSet<CaptureWindow>();

	constructor(private readonly deps: Dependencies) {
		this.enabled = deps.initialEnabled;
	}

	getState(): CaptureProtectionState {
		return {
			supported: this.deps.supported,
			platform: this.deps.platform,
			enabled: this.enabled,
			forced: this.holds > 0,
			active: this.isActive(),
		};
	}

	isActive(): boolean {
		return this.deps.supported && (this.enabled || this.holds > 0);
	}

	private update(change: () => void): void {
		const before = this.getState();
		change();
		const after = this.getState();
		if (before.active !== after.active) {
			for (const window of this.deps.listWindows()) {
				if (!window.isDestroyed() && !this.pinned.has(window)) this.apply(window, after.active);
			}
		}
		if (before.enabled !== after.enabled || before.forced !== after.forced || before.active !== after.active) {
			this.deps.onChange(after);
		}
	}

	private apply(window: CaptureWindow, enabled: boolean): void {
		try {
			window.setContentProtection(enabled);
		} catch (error) {
			console.error('[CaptureProtection] Failed to protect window:', error);
		}
	}

	setEnabled(enabled: boolean): CaptureProtectionState {
		if (this.enabled !== enabled)
			this.update(() => {
				this.enabled = enabled;
				this.deps.persist(enabled);
			});
		return this.getState();
	}

	hold(_reason: string): () => void {
		this.update(() => {
			this.holds++;
		});
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.update(() => {
				this.holds--;
			});
		};
	}

	pinWindow(window: CaptureWindow, alreadyProtected = false): void {
		this.pinned.add(window);
		if (!alreadyProtected && !window.isDestroyed()) this.apply(window, true);
	}

	attachWindow(window: CaptureWindow): void {
		if (!window.isDestroyed() && !this.pinned.has(window) && this.isActive()) this.apply(window, true);
	}
}
