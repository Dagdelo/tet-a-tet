// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {GuildIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {SoundboardBlockParams, SoundboardBlocksResponse} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {getSoundboardBlockService} from './SoundboardBlockService';
import {SoundboardEnabled} from './SoundboardFlag';
import {soundboardIpKey} from './SoundboardIpLimits';

const meta = (
	operationId: string,
	summary: string,
	responseSchema: typeof SoundboardBlocksResponse | null,
	statusCode: 200 | 204,
) => ({
	operationId,
	summary,
	description: summary,
	responseSchema,
	statusCode,
	security: ['bearerToken', 'sessionToken'] as Array<'bearerToken' | 'sessionToken'>,
	tags: ['Voice'],
});
export function SoundboardBlockController(app: HonoApp): void {
	app.get(
		'/tetatet/soundboard/guilds/:guild_id/blocks',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		Validator('param', GuildIdParam),
		OpenAPI(meta('tetatet_soundboard_blocks_list', 'List community sound blocks', SoundboardBlocksResponse, 200)),
		async (ctx) => {
			return ctx.json(
				await getSoundboardBlockService().list({
					user: ctx.get('user'),
					guildId: createGuildID(ctx.req.valid('param').guild_id),
				}),
				200,
			);
		},
	);
	app.put(
		'/tetatet/soundboard/guilds/:guild_id/blocks/:sound_id',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardBlockParams),
		OpenAPI(meta('tetatet_soundboard_block', 'Block a community sound', null, 204)),
		async (ctx) => {
			const params = ctx.req.valid('param');
			await getSoundboardBlockService().block({
				user: ctx.get('user'),
				guildId: createGuildID(params.guild_id),
				soundId: params.sound_id,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				reason: ctx.get('auditLogReason') ?? null,
			});
			return ctx.body(null, 204);
		},
	);
	app.delete(
		'/tetatet/soundboard/guilds/:guild_id/blocks/:sound_id',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardBlockParams),
		OpenAPI(meta('tetatet_soundboard_unblock', 'Unblock a community sound', null, 204)),
		async (ctx) => {
			const params = ctx.req.valid('param');
			await getSoundboardBlockService().unblock({
				user: ctx.get('user'),
				guildId: createGuildID(params.guild_id),
				soundId: params.sound_id,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				reason: ctx.get('auditLogReason') ?? null,
			});
			return ctx.body(null, 204);
		},
	);
}
