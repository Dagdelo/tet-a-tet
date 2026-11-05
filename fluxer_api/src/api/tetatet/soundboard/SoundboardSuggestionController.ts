// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {RequestBodyLimit} from '@app/api/middleware/RequestBodyLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {GuildIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {SOUNDBOARD_UPLOAD_BODY_LIMIT_BYTES} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardSoundEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {
	SoundboardSuggestionApproveRequest,
	SoundboardSuggestionCreateRequest,
	SoundboardSuggestionEntry,
	SoundboardSuggestionListResponse,
	SoundboardSuggestionParams,
	SoundboardSuggestionRejectRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {SoundboardEnabled} from './SoundboardFlag';
import {soundboardIpKey} from './SoundboardIpLimits';
import {toSoundEntry} from './SoundboardSerializers';
import {getSoundboardDeps} from './SoundboardServices';
import {toSuggestionEntry} from './SoundboardSuggestionSerializers';
import {getSoundboardSuggestionService} from './SoundboardSuggestionService';
import {mintSoundboardUrl} from './SoundboardUrlSigner';

const meta = (
	operationId: string,
	summary: string,
	responseSchema:
		| typeof SoundboardSuggestionEntry
		| typeof SoundboardSuggestionListResponse
		| typeof SoundboardSoundEntry
		| null,
	statusCode: 200 | 201 | 204,
) => ({
	operationId,
	summary,
	description: summary,
	responseSchema,
	statusCode,
	security: ['bearerToken', 'sessionToken'] as Array<'bearerToken' | 'sessionToken'>,
	tags: ['Voice'],
});
export function SoundboardSuggestionController(app: HonoApp): void {
	app.post(
		'/tetatet/soundboard/guilds/:guild_id/suggestions',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_UPLOAD),
		RequestBodyLimit(SOUNDBOARD_UPLOAD_BODY_LIMIT_BYTES),
		Validator('param', GuildIdParam),
		Validator('json', SoundboardSuggestionCreateRequest),
		OpenAPI({
			...meta('tetatet_soundboard_suggestion_create', 'Suggest a sound', SoundboardSuggestionEntry, 201),
			requestSchema: SoundboardSuggestionCreateRequest,
		}),
		async (ctx) => {
			const user = ctx.get('user');
			const body = ctx.req.valid('json');
			const row = await getSoundboardSuggestionService().suggest({
				user,
				guildId: createGuildID(ctx.req.valid('param').guild_id),
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				channelId: body.channel_id,
				name: body.name,
				emoji: body.emoji ?? null,
				base64: body.audio,
			});
			return ctx.json(
				toSuggestionEntry(
					row,
					mintSoundboardUrl({
						soundId: String(row.sound_id),
						hash: row.hash,
						userId: String(user.id),
						nowMs: getSoundboardDeps().now(),
					}),
				),
				201,
			);
		},
	);
	app.get(
		'/tetatet/soundboard/guilds/:guild_id/suggestions',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		Validator('param', GuildIdParam),
		OpenAPI(
			meta('tetatet_soundboard_suggestion_list', 'List pending suggestions', SoundboardSuggestionListResponse, 200),
		),
		async (ctx) =>
			ctx.json(
				await getSoundboardSuggestionService().listPending({
					user: ctx.get('user'),
					guildId: createGuildID(ctx.req.valid('param').guild_id),
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				}),
				200,
			),
	);
	app.get(
		'/tetatet/soundboard/guilds/:guild_id/suggestions/@me',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		Validator('param', GuildIdParam),
		OpenAPI(
			meta('tetatet_soundboard_suggestion_list_mine', 'List your suggestions', SoundboardSuggestionListResponse, 200),
		),
		async (ctx) =>
			ctx.json(
				await getSoundboardSuggestionService().listMine({
					user: ctx.get('user'),
					guildId: createGuildID(ctx.req.valid('param').guild_id),
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				}),
				200,
			),
	);
	app.post(
		'/tetatet/soundboard/guilds/:guild_id/suggestions/:sound_id/approve',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardSuggestionParams),
		Validator('json', SoundboardSuggestionApproveRequest),
		OpenAPI({
			...meta('tetatet_soundboard_suggestion_approve', 'Approve a suggestion', SoundboardSoundEntry, 200),
			requestSchema: SoundboardSuggestionApproveRequest,
		}),
		async (ctx) => {
			const user = ctx.get('user');
			const params = ctx.req.valid('param');
			const body = ctx.req.valid('json');
			const row = await getSoundboardSuggestionService().approve({
				user,
				guildId: createGuildID(params.guild_id),
				soundId: params.sound_id,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				name: body.name,
				emoji: body.emoji,
				isDefault: body.is_default,
				reason: ctx.get('auditLogReason') ?? null,
			});
			return ctx.json(
				toSoundEntry(
					row,
					mintSoundboardUrl({
						soundId: String(row.sound_id),
						hash: row.hash,
						userId: String(user.id),
						nowMs: getSoundboardDeps().now(),
					}),
				),
				200,
			);
		},
	);
	app.post(
		'/tetatet/soundboard/guilds/:guild_id/suggestions/:sound_id/reject',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardSuggestionParams),
		Validator('json', SoundboardSuggestionRejectRequest),
		OpenAPI({
			...meta('tetatet_soundboard_suggestion_reject', 'Reject a suggestion', null, 204),
			requestSchema: SoundboardSuggestionRejectRequest,
		}),
		async (ctx) => {
			const params = ctx.req.valid('param');
			await getSoundboardSuggestionService().reject({
				user: ctx.get('user'),
				guildId: createGuildID(params.guild_id),
				soundId: params.sound_id,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				rejectionReason: ctx.req.valid('json').reason ?? null,
				reason: ctx.get('auditLogReason') ?? null,
			});
			return ctx.body(null, 204);
		},
	);
	app.delete(
		'/tetatet/soundboard/guilds/:guild_id/suggestions/:sound_id',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardSuggestionParams),
		OpenAPI(meta('tetatet_soundboard_suggestion_withdraw', 'Withdraw a suggestion', SoundboardSuggestionEntry, 200)),
		async (ctx) => {
			const params = ctx.req.valid('param');
			return ctx.json(
				await getSoundboardSuggestionService().withdraw({
					user: ctx.get('user'),
					guildId: createGuildID(params.guild_id),
					soundId: params.sound_id,
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				}),
				200,
			);
		},
	);
}
