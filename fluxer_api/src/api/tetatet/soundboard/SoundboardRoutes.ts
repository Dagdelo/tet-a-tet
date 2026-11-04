// SPDX-License-Identifier: AGPL-3.0-or-later
import type {HonoApp} from '@app/api/types/HonoEnv';
import {SoundboardGuildController} from './SoundboardGuildController';
import {SoundboardLibraryController} from './SoundboardLibraryController';
import {SoundboardPlayController} from './SoundboardPlayController';
import {SoundboardPolicyController} from './SoundboardPolicyController';
export function registerSoundboardRoutes(app: HonoApp): void {
	SoundboardGuildController(app);
	SoundboardLibraryController(app);
	SoundboardPlayController(app);
	SoundboardPolicyController(app);
}
