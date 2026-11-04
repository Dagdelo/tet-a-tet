// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {GuildIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {SoundboardPolicy, SoundboardPolicyUpdateRequest} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardEnabled} from './SoundboardFlag';
import {soundboardIpKey} from './SoundboardIpLimits';
import {getSoundboardPolicyService} from './SoundboardPolicyService';

export function SoundboardPolicyController(app: HonoApp): void {
	const path = '/tetatet/soundboard/guilds/:guild_id/policy';
	const meta = (operationId: string, summary: string) => ({
		operationId,
		summary,
		description: summary,
		responseSchema: SoundboardPolicy,
		statusCode: 200 as const,
		security: ['bearerToken', 'sessionToken'] as Array<'bearerToken' | 'sessionToken'>,
		tags: ['Voice'],
	});
	app.get(
		path,
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		Validator('param', GuildIdParam),
		OpenAPI(meta('tetatet_soundboard_policy_get', 'Read soundboard settings')),
		async (ctx) =>
			ctx.json(
				await getSoundboardPolicyService().get({
					user: ctx.get('user'),
					guildId: createGuildID(ctx.req.valid('param').guild_id),
				}),
				200,
			),
	);
	app.patch(
		path,
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', GuildIdParam),
		Validator('json', SoundboardPolicyUpdateRequest),
		OpenAPI({
			...meta('tetatet_soundboard_policy_update', 'Update soundboard settings'),
			requestSchema: SoundboardPolicyUpdateRequest,
		}),
		async (ctx) =>
			ctx.json(
				await getSoundboardPolicyService().update({
					user: ctx.get('user'),
					guildId: createGuildID(ctx.req.valid('param').guild_id),
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
					patch: ctx.req.valid('json'),
					reason: ctx.get('auditLogReason') ?? null,
				}),
				200,
			),
	);
}
