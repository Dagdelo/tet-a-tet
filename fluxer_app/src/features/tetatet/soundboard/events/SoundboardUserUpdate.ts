// SPDX-License-Identifier: AGPL-3.0-or-later

import type {GatewayHandlerContext} from '@app/features/gateway/events/EventRouter';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {isSoundboardEnabled} from '@app/features/tetatet/soundboard/state/SoundboardFlag';
import {startSoundboardSessionSync} from '@app/features/tetatet/soundboard/state/SoundboardSessionSync';
import SoundboardUserState from '@app/features/tetatet/soundboard/state/SoundboardUserState';
import {SoundboardUserUpdateEvent} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

const logger = new Logger('SoundboardUserUpdate');

export function handleSoundboardUserUpdate(data: unknown, _context: GatewayHandlerContext): void {
	if (!isSoundboardEnabled()) return;

	const parsed = SoundboardUserUpdateEvent.safeParse(data);
	if (!parsed.success) {
		logger.warn('Dropped malformed soundboard user update event', {
			paths: parsed.error.issues.map((issue) => issue.path.join('.')),
		});
		return;
	}
	startSoundboardSessionSync();
	SoundboardUserState.applyState(parsed.data);
}
