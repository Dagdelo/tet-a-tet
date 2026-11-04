// SPDX-License-Identifier: AGPL-3.0-or-later

import type {HonoApp} from '@app/api/types/HonoEnv';
import {SoundboardBlockController} from './SoundboardBlockController';
import {SoundboardGuildController} from './SoundboardGuildController';
import {SoundboardLibraryController} from './SoundboardLibraryController';
import {SoundboardPlayController} from './SoundboardPlayController';
import {SoundboardPolicyController} from './SoundboardPolicyController';
import {SoundboardReportController} from './SoundboardReportController';
import {SoundboardUserStateController} from './SoundboardUserStateController';
export function registerSoundboardRoutes(app: HonoApp): void {
	SoundboardBlockController(app);
	SoundboardGuildController(app);
	SoundboardLibraryController(app);
	SoundboardPlayController(app);
	SoundboardPolicyController(app);
	SoundboardReportController(app);
	SoundboardUserStateController(app);
}
