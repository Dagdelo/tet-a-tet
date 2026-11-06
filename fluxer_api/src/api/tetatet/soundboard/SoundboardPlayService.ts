// SPDX-License-Identifier: AGPL-3.0-or-later
import {createChannelID, createUserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getChannelRepository} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {RateLimitError} from '@fluxer/errors/src/domains/core/RateLimitError';
import {
	SOUNDBOARD_DM_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE,
	SOUNDBOARD_MEMBER_PLAYS_PER_MINUTE,
	SoundboardErrorCodes,
	SoundboardGatewayEvents,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardPlayResponse} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {listUsersBlocking} from './SoundboardBlockLookup';
import {evaluateDmRoster, evaluateGuildRoster} from './SoundboardEligibility';
import {SoundboardError} from './SoundboardErrors';
import {fanOut} from './SoundboardFanout';
import {assertSoundboardEnabled} from './SoundboardFlag';
import {resolveGuildSoundboardAccess} from './SoundboardGuildAccess';
import {checkSoundboardIpLimit} from './SoundboardIpLimits';
import {evaluateSoundPlayability} from './SoundboardPlayability';
import {loadPlayabilityInputs} from './SoundboardPlayabilityInputs';
import {getSoundboardPolicyRepository} from './SoundboardPolicyRepository';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import type {TetatetSoundRow} from './SoundboardTables';
import {trendingScopeForPlay} from './SoundboardTrending';
import {mintSoundboardUrl} from './SoundboardUrlSigner';

export const PLAY_ISSUE_DEADLINE_MS = 5000;

async function recordPlayStats({
	sound,
	senderId,
	guildId,
	issuedAt,
}: {
	sound: TetatetSoundRow;
	senderId: string;
	guildId: string | null;
	issuedAt: number;
}): Promise<void> {
	try {
		const scope = trendingScopeForPlay({senderId, guildId});
		await getSoundboardDeps().kv.recordTrendingPlay(scope, String(sound.sound_id), issuedAt);
		await getSoundboardDeps().kv.recordRecentPlay(senderId, String(sound.sound_id), issuedAt);
	} catch (error) {
		Logger.error({error, sound_id: String(sound.sound_id)}, 'soundboard play stats failed');
	}
	if (guildId !== null && sound.owner_kind === 'guild' && String(sound.owner_id) !== guildId) {
		try {
			await getSoundboardDeps().kv.recordExternalPlay(guildId, String(sound.sound_id), senderId, issuedAt);
		} catch (error) {
			Logger.error({error, sound_id: String(sound.sound_id)}, 'soundboard external play recording failed');
		}
	}
}
function rateLimited(ms: number, limit: number, now: number): never {
	throw new RateLimitError({
		retryAfter: Math.ceil(ms / 1000),
		retryAfterDecimal: ms / 1000,
		limit,
		resetTime: new Date(now + ms),
		scope: 'user',
	});
}
export async function play({
	user,
	channelId,
	soundId,
	connectionId,
	playId,
	ipKey,
}: {
	user: User;
	channelId: bigint;
	soundId: bigint;
	connectionId: string;
	playId: string;
	ipKey: string | null;
}): Promise<SoundboardPlayResponse> {
	const {kv, now} = getSoundboardDeps();
	const started = now();
	assertSoundboardEnabled(user);
	await checkSoundboardIpLimit('mint', ipKey);
	const channel = await getChannelRepository().channelData.findUnique(createChannelID(channelId));
	if (!channel) throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_CHANNEL, 404);
	if (channel.guildId !== null) {
		await resolveGuildSoundboardAccess({userId: user.id, channel, now: now()});
	} else {
		if (channel.type !== ChannelTypes.DM && channel.type !== ChannelTypes.GROUP_DM)
			throw new SoundboardError(SoundboardErrorCodes.CHANNEL_NOT_SUPPORTED, 403);
		if (!channel.recipientIds.has(user.id)) throw new SoundboardError(SoundboardErrorCodes.UNKNOWN_CHANNEL, 404);
	}
	const senderId = String(user.id),
		channelKey = String(channelId),
		soundKey = String(soundId),
		channelEntry = `${senderId}:${playId}`;
	const claim = await kv.claimPlay(senderId, playId).catch(() => {
		throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
	});
	if (claim.state === 'pending') throw new SoundboardError(SoundboardErrorCodes.PLAY_IN_PROGRESS, 409);
	if (claim.state === 'accepted') return {...JSON.parse(claim.body), duplicate: true, server_time: now()};
	let accepted = false,
		memberTouched = false,
		channelTouched = false;
	try {
		const gateway = getGatewayService();
		const {voiceStates} = await gateway
			.getVoiceStatesForChannel({
				channelId: createChannelID(channelId),
				...(channel.guildId !== null ? {guildId: channel.guildId} : {}),
			})
			.catch(() => {
				throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
			});
		const input = {entries: voiceStates, senderId, connectionId, blockingSenderIds: await listUsersBlocking(senderId)};
		const roster = channel.guildId !== null ? evaluateGuildRoster(input) : evaluateDmRoster(input);
		if (roster.sender === 'muted' || roster.sender === 'suppressed')
			throw new SoundboardError(SoundboardErrorCodes.MUTED, 403, {
				reason: roster.sender === 'muted' ? 'mute' : 'suppress',
			});
		if (roster.sender !== 'ok')
			throw new SoundboardError(
				roster.sender === 'deafened' ? SoundboardErrorCodes.DEAFENED : SoundboardErrorCodes.NOT_IN_CALL,
				403,
			);
		const readAt = now();
		const sound = await new SoundboardRepository().getSound(soundId);
		const policy = channel.guildId !== null ? await getSoundboardPolicyRepository().getPolicy(channel.guildId) : null;
		const playability = evaluateSoundPlayability({
			sound,
			senderId,
			guildId: channel.guildId === null ? null : String(channel.guildId),
			allowPersonal: policy?.allow_personal ?? true,
			...(await loadPlayabilityInputs({sound, senderId: user.id, guildId: channel.guildId, policy})),
		});
		if (playability === 'not_playable' || !sound)
			throw new SoundboardError(SoundboardErrorCodes.SOUND_NOT_PLAYABLE, 403);
		if (playability === 'personal_disabled') throw new SoundboardError(SoundboardErrorCodes.PERSONAL_DISABLED, 403);
		if (playability === 'external_disabled') throw new SoundboardError(SoundboardErrorCodes.EXTERNAL_DISABLED, 403);
		if (playability === 'blocked') throw new SoundboardError(SoundboardErrorCodes.SOUND_BLOCKED, 403);
		const windowAt = now();
		memberTouched = true;
		const member = await kv
			.checkMemberWindow(senderId, playId, windowAt, SOUNDBOARD_MEMBER_PLAYS_PER_MINUTE)
			.catch(() => {
				throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
			});
		if (!member.allowed) rateLimited(member.retryAfterMs, SOUNDBOARD_MEMBER_PLAYS_PER_MINUTE, windowAt);
		channelTouched = true;
		const channelWindow = await (policy
			? kv.checkGuildChannelWindows(channelKey, senderId, channelEntry, windowAt, {
					limit: Math.min(policy.channel_limit_per_min, SOUNDBOARD_MAX_CHANNEL_PLAYS_PER_MINUTE),
					cooldownMs: policy.cooldown_s * 1000,
				})
			: kv.checkChannelWindow(channelKey, channelEntry, windowAt, SOUNDBOARD_DM_CHANNEL_PLAYS_PER_MINUTE)
		).catch(() => {
			throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		});
		if (!channelWindow.allowed)
			rateLimited(
				channelWindow.retryAfterMs,
				'limit' in channelWindow && typeof channelWindow.limit === 'number'
					? channelWindow.limit
					: SOUNDBOARD_DM_CHANNEL_PLAYS_PER_MINUTE,
				windowAt,
			);
		const issued = now();
		if (issued - readAt > PLAY_ISSUE_DEADLINE_MS) throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		const urls = new Map(
			roster.recipients.map((id) => [
				id,
				mintSoundboardUrl({soundId: soundKey, hash: sound.hash, userId: id, nowMs: issued}),
			]),
		);
		await kv.writeReceipts(roster.recipients, soundKey).catch(() => {
			throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		});
		const senderUrl = urls.get(senderId)!;
		const response: SoundboardPlayResponse = {
			play_id: playId,
			issued_at: issued,
			server_time: now(),
			url: senderUrl.url,
			url_expires_at: senderUrl.expiresAtMs,
			duplicate: false,
		};
		await kv.storeAcceptedPlay(senderId, playId, JSON.stringify(response)).catch(() => {
			throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		});
		accepted = true;
		const acceptedMs = now() - started,
			dispatchStart = now();
		const guildId = channel.guildId === null ? null : String(channel.guildId);
		const scope = trendingScopeForPlay({senderId, guildId});
		const dispatch = fanOut(
			roster.recipients,
			32,
			250,
			async (id) => {
				const url = urls.get(id)!;
				await gateway.dispatchPresence({
					userId: createUserID(BigInt(id)),
					event: SoundboardGatewayEvents.SOUND_PLAY,
					data: {
						play_id: playId,
						issued_at: issued,
						channel_id: channelKey,
						guild_id: channel.guildId === null ? null : String(channel.guildId),
						sender_id: senderId,
						sound: {
							id: soundKey,
							name: sound.name,
							hash: sound.hash,
							duration_ms: sound.duration_ms,
							owner_kind: sound.owner_kind,
							owner_id: String(sound.owner_id),
						},
						url: url.url,
						url_expires_at: url.expiresAtMs,
					},
				});
			},
			now,
		);
		const [result] = await Promise.all([dispatch, recordPlayStats({sound, senderId, guildId, issuedAt: issued})]);
		Logger.info(
			{
				play_id: playId,
				trending_scope: scope,
				channel_id: channelKey,
				guild_id: channel.guildId === null ? null : String(channel.guildId),
				roster_entries: voiceStates.length,
				recipients: roster.recipients.length,
				settled: result.settled,
				pending: result.pending,
				accepted_ms: acceptedMs,
				dispatch_start_ms: dispatchStart,
				settle_ms: result.settleMs,
				dispatch_ms: now() - dispatchStart,
			},
			'soundboard play dispatched',
		);
		return {...response, server_time: now()};
	} finally {
		if (!accepted) {
			if (memberTouched) await kv.removeMemberEntry(senderId, playId).catch(() => {});
			if (channelTouched)
				await (channel.guildId !== null
					? kv.removeGuildChannelEntries(channelKey, senderId, channelEntry)
					: kv.removeChannelEntry(channelKey, channelEntry)
				).catch(() => {});
			await kv.releasePlay(senderId, playId).catch(() => {});
		}
	}
}
