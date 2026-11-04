// SPDX-License-Identifier: AGPL-3.0-or-later
import {getKVClient} from '@app/api/middleware/ServiceRegistry';
import {evictSoundboard, type SoundboardEvictClient} from './SoundboardEvictClient';
import {RedisSoundboardKvStore, type SoundboardKvStore} from './SoundboardKvStore';
import {probeSoundboard, type SoundboardProbe} from './SoundboardProbeClient';
export interface SoundboardDeps {
	kv: SoundboardKvStore;
	probe: SoundboardProbe;
	evict: SoundboardEvictClient;
	now: () => number;
}
let overrides: Partial<SoundboardDeps> | null = null;
export function getSoundboardDeps(): SoundboardDeps {
	return {
		kv: overrides?.kv ?? new RedisSoundboardKvStore(getKVClient()),
		probe: overrides?.probe ?? probeSoundboard,
		evict: overrides?.evict ?? evictSoundboard,
		now: overrides?.now ?? Date.now,
	};
}
export function setSoundboardDepsForTesting(deps: Partial<SoundboardDeps> | null): void {
	overrides = deps;
}
