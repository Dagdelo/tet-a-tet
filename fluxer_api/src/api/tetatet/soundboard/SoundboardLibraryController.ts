// SPDX-License-Identifier: AGPL-3.0-or-later
import {createChannelID} from '@app/api/BrandedTypes';
import {DefaultUserOnly, LoginRequired} from '@app/api/middleware/AuthMiddleware';
import {RateLimitMiddleware} from '@app/api/middleware/RateLimitMiddleware';
import {RequestBodyLimit} from '@app/api/middleware/RequestBodyLimitMiddleware';
import {OpenAPI} from '@app/api/middleware/ResponseTypeMiddleware';
import {getChannelRepository} from '@app/api/middleware/ServiceSingletons';
import {RateLimitConfigs} from '@app/api/RateLimitConfig';
import type {HonoApp} from '@app/api/types/HonoEnv';
import {Validator} from '@app/api/Validator';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {ChannelIdParam} from '@fluxer/schema/src/domains/common/CommonParamSchemas';
import {
	SOUNDBOARD_UPLOAD_BODY_LIMIT_BYTES,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {
	SoundboardMeResponse,
	SoundboardPickerResponse,
	SoundboardSoundCreateRequest,
	SoundboardSoundEntry,
	SoundboardSoundIdParam,
	SoundboardSoundUpdateRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardError} from './SoundboardErrors';
import {SoundboardEnabled} from './SoundboardFlag';
import {resolveGuildSoundboardAccess} from './SoundboardGuildAccess';
import {getSoundboardGuildSoundService} from './SoundboardGuildSoundService';
import {checkSoundboardIpLimit, soundboardIpKey} from './SoundboardIpLimits';
import {getSoundboardPolicyRepository} from './SoundboardPolicyRepository';
import {toSoundEntry} from './SoundboardSerializers';
import {getSoundboardDeps} from './SoundboardServices';
import {deleteSound, listPersonal, update, upload} from './SoundboardSoundService';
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
const metadata = (
	operationId: string,
	summary: string,
	responseSchema: typeof SoundboardMeResponse | typeof SoundboardSoundEntry | typeof SoundboardPickerResponse | null,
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
export function SoundboardLibraryController(app: HonoApp): void {
	app.get(
		'/tetatet/soundboard/@me',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		OpenAPI(metadata('tetatet_soundboard_me', 'List personal sounds', SoundboardMeResponse, 200)),
		async (ctx) => {
			const user = ctx.get('user');
			await checkSoundboardIpLimit('mint', soundboardIpKey(ctx.get('apiContext').request.clientIp));
			const sounds = await listPersonal(user.id);
			return ctx.json(
				{
					server_time: getSoundboardDeps().now(),
					sounds: sounds.map((row) => entry(row, user.id)),
					favorites: [],
					pins: [],
					volume: 100,
				},
				200,
			);
		},
	);
	app.post(
		'/tetatet/soundboard/@me/sounds',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_UPLOAD),
		RequestBodyLimit(SOUNDBOARD_UPLOAD_BODY_LIMIT_BYTES),
		Validator('json', SoundboardSoundCreateRequest),
		OpenAPI({
			...metadata('tetatet_soundboard_upload', 'Upload a sound', SoundboardSoundEntry, 201),
			requestSchema: SoundboardSoundCreateRequest,
		}),
		async (ctx) => {
			const user = ctx.get('user');
			const body = ctx.req.valid('json');
			const row = await upload({
				user,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				name: body.name,
				emoji: body.emoji,
				base64: body.audio,
			});
			return ctx.json(entry(row, user.id), 201);
		},
	);
	app.patch(
		'/tetatet/soundboard/@me/sounds/:sound_id',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardSoundIdParam),
		Validator('json', SoundboardSoundUpdateRequest),
		OpenAPI({
			...metadata('tetatet_soundboard_update', 'Update a sound', SoundboardSoundEntry, 200),
			requestSchema: SoundboardSoundUpdateRequest,
		}),
		async (ctx) => {
			const user = ctx.get('user');
			const row = await update({
				userId: user.id,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				soundId: ctx.req.valid('param').sound_id,
				...ctx.req.valid('json'),
			});
			return ctx.json(entry(row, user.id), 200);
		},
	);
	app.delete(
		'/tetatet/soundboard/@me/sounds/:sound_id',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_MUTATE),
		Validator('param', SoundboardSoundIdParam),
		OpenAPI(metadata('tetatet_soundboard_delete', 'Delete a sound', null, 204)),
		async (ctx) => {
			await deleteSound({
				userId: ctx.get('user').id,
				ipKey: soundboardIpKey(ctx.get('apiContext').request.clientIp),
				soundId: ctx.req.valid('param').sound_id,
			});
			return ctx.body(null, 204);
		},
	);
	app.get(
		'/tetatet/soundboard/channels/:channel_id/picker',
		LoginRequired,
		DefaultUserOnly,
		SoundboardEnabled,
		RateLimitMiddleware(RateLimitConfigs.TETATET_SOUNDBOARD_READ),
		Validator('param', ChannelIdParam),
		OpenAPI(metadata('tetatet_soundboard_picker', 'List sounds for a call', SoundboardPickerResponse, 200)),
		async (ctx) => {
			const user = ctx.get('user');
			await checkSoundboardIpLimit('mint', soundboardIpKey(ctx.get('apiContext').request.clientIp));
			const channel = await getChannelRepository().channelData.findUnique(
				createChannelID(ctx.req.valid('param').channel_id),
			);
			if (!channel) throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_CHANNEL, 404);
			let personalAllowed: boolean | undefined;
			let defaults: Array<TetatetSoundRow> = [];
			if (channel.guildId !== null) {
				await resolveGuildSoundboardAccess({userId: user.id, channel, now: getSoundboardDeps().now(), picker: true});
				personalAllowed = (await getSoundboardPolicyRepository().getPolicy(channel.guildId)).allow_personal;
				defaults = await getSoundboardGuildSoundService().listLiveDefaults(channel.guildId);
			} else {
				if (channel.type !== ChannelTypes.DM && channel.type !== ChannelTypes.GROUP_DM)
					throw new SoundboardError(SoundboardErrorCodes.CHANNEL_NOT_SUPPORTED, 403);
				if (!channel.recipientIds.has(user.id)) throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_CHANNEL, 404);
			}
			const sounds = personalAllowed === false ? [] : await listPersonal(user.id);
			return ctx.json(
				{
					server_time: getSoundboardDeps().now(),
					pinned: [],
					trending: [],
					defaults: defaults.map((row) => entry(row, user.id)),
					favorites: [],
					personal: sounds.map((row) => entry(row, user.id)),
					...(personalAllowed === undefined ? {} : {personal_allowed: personalAllowed}),
				},
				200,
			);
		},
	);
}
