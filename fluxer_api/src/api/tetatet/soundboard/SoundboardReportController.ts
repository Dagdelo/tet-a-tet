// SPDX-License-Identifier: AGPL-3.0-or-later
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {ReportResponse} from '@fluxer/schema/src/domains/report/ReportSchemas';
import {
	SoundboardReportRequest,
	SoundboardReportTarget,
	SoundboardReportTargetQuery,
	SoundboardSoundIdParam,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardEnabled} from './SoundboardFlag';
import {soundboardIpKey} from './SoundboardIpLimits';
import {getSoundReportTarget, reportSound} from './SoundboardReportService';

export function SoundboardReportController(app: HonoApp): void {
	app.get(
		'/tetatet/soundboard/sounds/:sound_id/report-target',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		Validator('param', SoundboardSoundIdParam),
		Validator('query', SoundboardReportTargetQuery),
		OpenAPI({
			operationId: 'tetatet_soundboard_report_target',
			summary: 'Get sound report target',
			description: 'Get the uploader of a reportable sound',
			responseSchema: SoundboardReportTarget,
			statusCode: 200,
			security: ['bearerToken', 'sessionToken'],
			tags: ['Voice'],
		}),
		async (ctx) =>
			ctx.json(
				await getSoundReportTarget({
					user: ctx.get('user'),
					soundId: ctx.req.valid('param').sound_id,
					channelId: ctx.req.valid('query').channel_id ? BigInt(ctx.req.valid('query').channel_id!) : null,
				}),
				200,
			),
	);
	app.post(
		'/tetatet/soundboard/sounds/:sound_id/report',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.REPORT_CREATE),
		Validator('param', SoundboardSoundIdParam),
		Validator('json', SoundboardReportRequest),
		OpenAPI({
			operationId: 'tetatet_soundboard_report',
			summary: 'Report a sound',
			description: 'Report the uploader of a sound',
			requestSchema: SoundboardReportRequest,
			responseSchema: ReportResponse,
			statusCode: 201,
			security: ['bearerToken', 'sessionToken'],
			tags: ['Voice'],
		}),
		async (ctx) => {
			const user = ctx.get('user');
			return ctx.json(
				await reportSound({
					user,
					ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
					soundId: ctx.req.valid('param').sound_id,
					answers: ctx.req.valid('json'),
					submit: (data) =>
						ctx
							.get('reportRequestService')
							.submitUserReportFlow({user, request: ctx.req.raw, data, locale: ctx.get('requestLocale') ?? null}),
				}),
				201,
			);
		},
	);
}
