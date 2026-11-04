// SPDX-License-Identifier: AGPL-3.0-or-later

import GatewaySessions from '@app/features/gateway/transport/GatewaySessionPool';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import SoundboardLibrary from '@app/features/tetatet/soundboard/state/SoundboardLibrary';
import {reaction} from 'mobx';

let dispose: (() => void) | null = null;

export function startSoundboardSessionSync(): void {
	if (dispose !== null) return;
	dispose = reaction(
		() => GatewaySessions.foregroundConnection.isReady,
		(ready, previous) => {
			if (!ready || previous !== false) return;
			if (!isSoundboardEnabled()) return;
			void SoundboardLibrary.load(true);
		},
	);
}

export function stopSoundboardSessionSync(): void {
	dispose?.();
	dispose = null;
}
