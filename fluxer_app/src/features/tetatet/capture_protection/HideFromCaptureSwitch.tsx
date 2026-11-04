// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import type {CaptureProtectionState} from '@app/features/tetatet/capture_protection/CaptureProtectionTypes';
import {DESCRIPTION, FORCED, LABEL, MAC_NOTE} from '@app/features/tetatet/capture_protection/HideFromCaptureMessages';
import {getHideFromCaptureView} from '@app/features/tetatet/capture_protection/HideFromCaptureView';
import {Switch} from '@app/features/ui/components/form/FormSwitch';
import {getElectronAPI} from '@app/features/ui/utils/NativeUtils';
import {useLingui} from '@lingui/react/macro';
import {useEffect, useState} from 'react';

const logger = new Logger('HideFromCaptureSwitch');

export function HideFromCaptureSwitch() {
	const {i18n} = useLingui();
	const [state, setState] = useState<CaptureProtectionState | null>(null);
	const api = getElectronAPI()?.captureProtection;
	useEffect(() => {
		if (!api) return;
		let mounted = true;
		let changed = false;
		const unsubscribe = api.onChange((next) => {
			changed = true;
			setState(next);
		});
		void api
			.getState()
			.then((next) => {
				if (mounted && !changed) setState(next);
			})
			.catch((error) => logger.error('Failed to get capture protection state', {error}));
		return () => {
			mounted = false;
			unsubscribe();
		};
	}, [api]);
	const view = getHideFromCaptureView(state);
	if (!view.visible || !api) return null;
	const description = view.disabled
		? i18n._(FORCED)
		: [i18n._(DESCRIPTION), view.showMacNote ? i18n._(MAC_NOTE) : ''].filter(Boolean).join(' ');
	return (
		<Switch
			label={i18n._(LABEL)}
			description={description}
			value={view.checked}
			disabled={view.disabled}
			onChange={(enabled) => {
				void api
					.setEnabled(enabled)
					.then(setState)
					.catch((error) => logger.error('Failed to set capture protection', {error}));
			}}
			data-flx="tetatet.capture-protection.hide-from-capture-switch.switch"
		/>
	);
}
