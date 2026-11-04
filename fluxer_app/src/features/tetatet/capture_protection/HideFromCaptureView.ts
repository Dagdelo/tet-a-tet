// SPDX-License-Identifier: AGPL-3.0-or-later

import type {CaptureProtectionState} from './CaptureProtectionTypes';

export function getHideFromCaptureView(state: CaptureProtectionState | null) {
	return {
		visible: !!state?.supported,
		checked: !!(state?.enabled || state?.forced),
		disabled: !!state?.forced,
		showMacNote: state?.platform === 'darwin',
	};
}
