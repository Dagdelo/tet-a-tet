// SPDX-License-Identifier: AGPL-3.0-or-later
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {setLimitOverride} from '@app/api/test/LimitTestUtils';
import type {SoundboardEvictRequest} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {setSoundboardDepsForTesting} from '../SoundboardServices';
import {parseStrictPcmWav} from '../SoundboardWav';
import {InMemorySoundboardKvStore} from './InMemorySoundboardKvStore';
export async function installSoundboardTestServices(harness: ApiTestHarness) {
	let now = Date.now();
	const kv = new InMemorySoundboardKvStore(() => now);
	const evictions: Array<SoundboardEvictRequest> = [];
	const state = {
		kv,
		evictions,
		probe: async (base64: string): Promise<number | null> => {
			const wav = parseStrictPcmWav(Buffer.from(base64, 'base64'));
			return wav.ok ? wav.durationMs / 1000 : null;
		},
		setNow(value: number) {
			now = value;
		},
	};
	setSoundboardDepsForTesting({
		kv,
		now: () => now,
		probe: (base64) => state.probe(base64),
		evict: async (request) => {
			evictions.push(request);
		},
	});
	const resetFlag = await setLimitOverride(harness, {feature_tetatet_soundboard: 1});
	return Object.assign(state, {resetFlag});
}
export function resetSoundboardTestServices(): void {
	setSoundboardDepsForTesting(null);
}
