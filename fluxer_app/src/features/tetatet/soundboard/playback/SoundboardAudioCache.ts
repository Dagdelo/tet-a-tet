// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';

const logger = new Logger('SoundboardAudioCache');

const BUFFER_CACHE_LIMIT = 32;
const CACHE_NAME = 'tetatet-soundboard-v1';
const CACHE_KEY_PREFIX = 'https://soundboard.invalid/';

function cacheKey(hash: string): string {
	return `${CACHE_KEY_PREFIX}${hash}`;
}

class SoundboardAudioCache {
	private buffers = new Map<string, AudioBuffer>();

	getBuffer(hash: string): AudioBuffer | null {
		const buffer = this.buffers.get(hash);
		if (!buffer) return null;
		this.buffers.delete(hash);
		this.buffers.set(hash, buffer);
		return buffer;
	}

	setBuffer(hash: string, buffer: AudioBuffer): void {
		this.buffers.delete(hash);
		this.buffers.set(hash, buffer);
		while (this.buffers.size > BUFFER_CACHE_LIMIT) {
			const oldest = this.buffers.keys().next();
			if (oldest.done) break;
			this.buffers.delete(oldest.value);
		}
	}

	async getBytes(hash: string): Promise<ArrayBuffer | null> {
		try {
			if (typeof caches === 'undefined') return null;
			const cache = await caches.open(CACHE_NAME);
			const response = await cache.match(cacheKey(hash));
			return response ? await response.arrayBuffer() : null;
		} catch (error) {
			logger.debug('Cache Storage read failed', {hash, error_name: error instanceof Error ? error.name : undefined});
			return null;
		}
	}

	async putBytes(hash: string, bytes: ArrayBuffer): Promise<void> {
		try {
			if (typeof caches === 'undefined') return;
			const cache = await caches.open(CACHE_NAME);
			await cache.put(cacheKey(hash), new Response(bytes, {headers: {'Content-Type': 'audio/wav'}}));
		} catch (error) {
			logger.debug('Cache Storage write failed', {hash, error_name: error instanceof Error ? error.name : undefined});
		}
	}

	async deleteBytes(hash: string): Promise<void> {
		try {
			if (typeof caches === 'undefined') return;
			const cache = await caches.open(CACHE_NAME);
			await cache.delete(cacheKey(hash));
		} catch {
			// Memory-only fallback.
		}
	}

	reset(): void {
		this.buffers.clear();
	}
}

export default new SoundboardAudioCache();
