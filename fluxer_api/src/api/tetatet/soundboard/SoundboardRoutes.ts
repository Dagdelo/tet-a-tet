// SPDX-License-Identifier: AGPL-3.0-or-later
import type {HonoApp} from '@app/api/types/HonoEnv';
import {SoundboardLibraryController} from './SoundboardLibraryController';
import {SoundboardPlayController} from './SoundboardPlayController';
export function registerSoundboardRoutes(app: HonoApp): void {
	SoundboardLibraryController(app);
	SoundboardPlayController(app);
}
