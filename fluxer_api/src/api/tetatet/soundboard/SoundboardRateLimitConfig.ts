// SPDX-License-Identifier: AGPL-3.0-or-later
import type {RouteRateLimitConfig} from '@app/api/middleware/RateLimitMiddleware';
import {ms} from 'itty-time';
export const SoundboardRateLimitConfigs = {
	TETATET_SOUNDBOARD_READ: {
		bucket: 'tetatet:soundboard:read',
		config: {limit: 60, windowMs: ms('1 minute')},
	} as RouteRateLimitConfig,
	TETATET_SOUNDBOARD_UPLOAD: {
		bucket: 'tetatet:soundboard:upload',
		config: {limit: 10, windowMs: ms('10 minutes')},
	} as RouteRateLimitConfig,
	TETATET_SOUNDBOARD_MUTATE: {
		bucket: 'tetatet:soundboard:mutate',
		config: {limit: 30, windowMs: ms('1 minute')},
	} as RouteRateLimitConfig,
	TETATET_SOUNDBOARD_PLAY: {
		bucket: 'tetatet:soundboard:play',
		config: {limit: 60, windowMs: ms('1 minute')},
	} as RouteRateLimitConfig,
};
