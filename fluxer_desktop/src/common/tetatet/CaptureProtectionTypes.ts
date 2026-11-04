// SPDX-License-Identifier: AGPL-3.0-or-later

export interface CaptureProtectionState {
	supported: boolean;
	platform: string;
	enabled: boolean;
	forced: boolean;
	active: boolean;
}

export interface CaptureProtectionApi {
	getState(): Promise<CaptureProtectionState>;
	setEnabled(enabled: boolean): Promise<CaptureProtectionState>;
	onChange(callback: (state: CaptureProtectionState) => void): () => void;
}
