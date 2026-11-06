// SPDX-License-Identifier: AGPL-3.0-or-later
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {
	SoundboardPinsUpdateRequest,
	SoundboardPinsUpdateResponse,
	SoundboardSettingsUpdateRequest,
	SoundboardSoundIdParam,
	SoundboardUserState,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardEnabled} from './SoundboardFlag';
import {soundboardIpKey} from './SoundboardIpLimits';
import {addFavorite, removeFavorite, setPins, updateSettings} from './SoundboardUserStateService';

export function SoundboardUserStateController(app: HonoApp): void {
	const meta = (operationId: string, summary: string) => ({
		operationId,
		summary,
		description: summary,
		responseSchema: SoundboardUserState,
		statusCode: 200 as const,
		security: ['bearerToken', 'sessionToken'] as Array<'bearerToken' | 'sessionToken'>,
		tags: ['Voice'],
	});
	const favoritePath = '/tetatet/soundboard/@me/favorites/:sound_id';
	app.put(
		favoritePath,
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardSoundIdParam),
		OpenAPI(meta('tetatet_soundboard_favorite_add', 'Add a favorite')),
		async (ctx) =>
			ctx.json(
				await addFavorite({
					user: ctx.get('user'),
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
					soundId: ctx.req.valid('param').sound_id,
				}),
				200,
			),
	);
	app.delete(
		favoritePath,
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardSoundIdParam),
		OpenAPI(meta('tetatet_soundboard_favorite_remove', 'Remove a favorite')),
		async (ctx) =>
			ctx.json(
				await removeFavorite({
					user: ctx.get('user'),
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
					soundId: ctx.req.valid('param').sound_id,
				}),
				200,
			),
	);
	app.put(
		'/tetatet/soundboard/@me/pins',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('json', SoundboardPinsUpdateRequest),
		OpenAPI({
			...meta('tetatet_soundboard_pins_update', 'Update pins'),
			requestSchema: SoundboardPinsUpdateRequest,
			responseSchema: SoundboardPinsUpdateResponse,
		}),
		async (ctx) =>
			ctx.json(
				{
					...(await setPins({
						user: ctx.get('user'),
						ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
						scope: ctx.req.valid('json').scope,
						slots: ctx.req.valid('json').slots,
					})),
				},
				200,
			),
	);
	app.patch(
		'/tetatet/soundboard/@me/settings',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('json', SoundboardSettingsUpdateRequest),
		OpenAPI({
			...meta('tetatet_soundboard_settings_update', 'Update settings'),
			requestSchema: SoundboardSettingsUpdateRequest,
		}),
		async (ctx) =>
			ctx.json(
				await updateSettings({
					user: ctx.get('user'),
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
					volume: ctx.req.valid('json').volume,
				}),
				200,
			),
	);
}
