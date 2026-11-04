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
import {
	SoundboardGuildSoundListResponse,
	SoundboardGuildSoundParams,
	SoundboardGuildSoundUpdateRequest,
	SoundboardSoundCreateRequest,
	SoundboardSoundEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardEnabled} from './SoundboardFlag';
import {getSoundboardGuildSoundService} from './SoundboardGuildSoundService';
import {soundboardIpKey} from './SoundboardIpLimits';
import {toSoundEntry} from './SoundboardSerializers';
import {getSoundboardDeps} from './SoundboardServices';
import type {TetatetSoundRow} from './SoundboardTables';
import {mintSoundboardUrl} from './SoundboardUrlSigner';

const entry = (row: TetatetSoundRow, userId: bigint) =>
	toSoundEntry(
		row,
		mintSoundboardUrl({
			soundId: String(row.sound_id),
			hash: row.hash,
			userId: String(userId),
			nowMs: getSoundboardDeps().now(),
		}),
	);
const meta = (
	operationId: string,
	summary: string,
	responseSchema: typeof SoundboardSoundEntry | typeof SoundboardGuildSoundListResponse | null,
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
export function SoundboardGuildController(app: HonoApp): void {
	app.get(
		'/tetatet/soundboard/guilds/:guild_id/sounds',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		Validator('param', GuildIdParam),
		OpenAPI(meta('tetatet_soundboard_guild_list', 'List community sounds', SoundboardGuildSoundListResponse, 200)),
		async (ctx) => {
			const sounds = await getSoundboardGuildSoundService().list({
				user: ctx.get('user'),
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				guildId: createGuildID(ctx.req.valid('param').guild_id),
			});
			return ctx.json(
				{
					server_time: getSoundboardDeps().now(),
					sounds: sounds.map(({row, url, expiresAtMs}) => toSoundEntry(row, {url, expiresAtMs})),
				},
				200,
			);
		},
	);
	app.post(
		'/tetatet/soundboard/guilds/:guild_id/sounds',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_UPLOAD),
		RequestBodyLimit(SOUNDBOARD_UPLOAD_BODY_LIMIT_BYTES),
		Validator('param', GuildIdParam),
		Validator('json', SoundboardSoundCreateRequest),
		OpenAPI({
			...meta('tetatet_soundboard_guild_create', 'Upload a community sound', SoundboardSoundEntry, 201),
			requestSchema: SoundboardSoundCreateRequest,
		}),
		async (ctx) => {
			const user = ctx.get('user');
			const body = ctx.req.valid('json');
			const row = await getSoundboardGuildSoundService().create({
				user,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				guildId: createGuildID(ctx.req.valid('param').guild_id),
				name: body.name,
				emoji: body.emoji ?? null,
				base64: body.audio,
				reason: ctx.get('auditLogReason') ?? null,
			});
			return ctx.json(entry(row, user.id), 201);
		},
	);
	app.patch(
		'/tetatet/soundboard/guilds/:guild_id/sounds/:sound_id',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardGuildSoundParams),
		Validator('json', SoundboardGuildSoundUpdateRequest),
		OpenAPI({
			...meta('tetatet_soundboard_guild_update', 'Update a community sound', SoundboardSoundEntry, 200),
			requestSchema: SoundboardGuildSoundUpdateRequest,
		}),
		async (ctx) => {
			const user = ctx.get('user');
			const body = ctx.req.valid('json');
			const params = ctx.req.valid('param');
			const row = await getSoundboardGuildSoundService().update({
				user,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				guildId: createGuildID(params.guild_id),
				soundId: params.sound_id,
				name: body.name,
				emoji: body.emoji,
				isDefault: body.is_default,
				reason: ctx.get('auditLogReason') ?? null,
			});
			return ctx.json(entry(row, user.id), 200);
		},
	);
	app.delete(
		'/tetatet/soundboard/guilds/:guild_id/sounds/:sound_id',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardGuildSoundParams),
		OpenAPI(meta('tetatet_soundboard_guild_delete', 'Delete a community sound', null, 204)),
		async (ctx) => {
			const params = ctx.req.valid('param');
			await getSoundboardGuildSoundService().delete({
				user: ctx.get('user'),
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				guildId: createGuildID(params.guild_id),
				soundId: params.sound_id,
				reason: ctx.get('auditLogReason') ?? null,
			});
			return ctx.body(null, 204);
		},
	);
}
