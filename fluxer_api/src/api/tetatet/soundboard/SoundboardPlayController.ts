// SPDX-License-Identifier: AGPL-3.0-or-later
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {ChannelIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {SoundboardPlayRequest, SoundboardPlayResponse} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardEnabled} from './SoundboardFlag';
import {soundboardIpKey} from './SoundboardIpLimits';
import {play} from './SoundboardPlayService';

export function SoundboardPlayController(app: HonoApp): void {
	app.post(
		'/tetatet/soundboard/channels/:channel_id/plays',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_PLAY),
		Validator('param', ChannelIdParam),
		Validator('json', SoundboardPlayRequest),
		OpenAPI({
			operationId: 'tetatet_soundboard_play',
			summary: 'Play a sound',
			description: 'Play a sound',
			requestSchema: SoundboardPlayRequest,
			responseSchema: SoundboardPlayResponse,
			statusCode: 200,
			security: ['bearerToken', 'sessionToken'],
			tags: ['Voice'],
		}),
		async (ctx) => {
			const body = ctx.req.valid('json');
			return ctx.json(
				await play({
					user: ctx.get('user'),
					channelId: ctx.req.valid('param').channel_id,
					soundId: BigInt(body.sound_id),
					connectionId: body.connection_id,
					playId: body.play_id,
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				}),
				200,
			);
		},
	);
}
