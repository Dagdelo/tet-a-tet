// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {Logger} from '@app/api/Logger';
import type {SoundboardEvictRequest} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
export type SoundboardEvictClient = (request: SoundboardEvictRequest) => Promise<void>;
export const evictSoundboard: SoundboardEvictClient = async (request) => {
	try {
		const response = await fetch(
			`http://${Config.mediaProxy.host}:${Config.mediaProxy.port}/_tetatet_soundboard/evict`,
			{
				method: 'POST',
				headers: {'Content-Type': 'application/json', Authorization: `Bearer ${Config.mediaProxy.secretKey}`},
				body: JSON.stringify(request),
				signal: AbortSignal.timeout(1000),
			},
		);
		if (!response.ok) throw new Error(`Soundboard eviction returned ${response.status}`);
	} catch (error) {
		Logger.warn({error}, 'Soundboard eviction failed');
	}
};
