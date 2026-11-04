// SPDX-License-Identifier: AGPL-3.0-or-later
import {createChannelID, createGuildID, createReportID, createUserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {SYSTEM_USER_ID} from '@app/api/constants/Core';
import {Logger} from '@app/api/Logger';
import {getSnowflakeService} from '@app/api/middleware/ServiceRegistry';
import {
	getChannelRepository,
	getGuildRepository,
	getReportRepository,
	getStorageService,
	getUserRepository,
} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import {mapUserToPartialResponse} from '@app/api/user/UserMappers';
import {ChannelTypes} from '@fluxer/constants/src/ChannelConstants';
import {CannotReportYourselfError} from '@fluxer/errors/src/domains/moderation/CannotReportYourselfError';
import {UnknownUserError} from '@fluxer/errors/src/domains/user/UnknownUserError';
import type {ReportFlowUserSubmissionRequest} from '@fluxer/schema/src/domains/report/ReportFlowSchemas';
import type {ReportResponse} from '@fluxer/schema/src/domains/report/ReportSchemas';
import {
	SOUNDBOARD_REPORT_PIN_DAYS,
	SOUNDBOARD_REPORT_WRITE_ATTEMPTS,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardReportRequest} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {SoundboardError} from './SoundboardErrors';
import {assertSoundboardEnabled} from './SoundboardFlag';
import {resolveGuildSoundboardAccess} from './SoundboardGuildAccess';
import {checkSoundboardIpLimit} from './SoundboardIpLimits';
import {objectLockKey, soundboardObjectKey, soundboardReportEvidenceKey} from './SoundboardKeys';
import {evaluateSoundPlayability} from './SoundboardPlayability';
import {loadPlayabilityInputs} from './SoundboardPlayabilityInputs';
import {getSoundboardPolicyRepository} from './SoundboardPolicyRepository';
import {SoundboardReportRepository} from './SoundboardReportRepository';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import {retryLock} from './SoundboardSoundService';
import type {TetatetSoundReportRow} from './SoundboardTables';

export type SoundReportSubmit = (data: ReportFlowUserSubmissionRequest) => Promise<ReportResponse>;
const reports = new SoundboardReportRepository();
const sounds = new SoundboardRepository();
const unavailable = () => new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
const unknown = () => new SoundboardError(SoundboardErrorCodes.UNKNOWN_SOUND, 404);
const forbidden = () => new SoundboardError(SoundboardErrorCodes.REPORT_NOT_ALLOWED, 403);

export async function resolveSoundReport({
	user,
	soundId,
	channelId,
}: {
	user: User;
	soundId: bigint;
	channelId: bigint | null;
}) {
	assertSoundboardEnabled(user);
	const heard = await getSoundboardDeps().kv.hasReceipt(String(user.id), String(soundId));
	const sound = await sounds.getSound(soundId);
	if (!heard) {
		try {
			if (!sound || channelId === null) throw forbidden();
			const channel = await getChannelRepository().channelData.findUnique(createChannelID(channelId));
			if (!channel) throw forbidden();
			const guildId = channel.guildId;
			let policy = null;
			if (guildId !== null) {
				await resolveGuildSoundboardAccess({userId: user.id, channel, now: getSoundboardDeps().now(), picker: true});
				policy = await getSoundboardPolicyRepository().getPolicy(guildId);
			} else if (
				(channel.type !== ChannelTypes.DM && channel.type !== ChannelTypes.GROUP_DM) ||
				!channel.recipientIds.has(user.id)
			)
				throw forbidden();
			if (
				evaluateSoundPlayability({
					sound,
					senderId: String(user.id),
					guildId: guildId === null ? null : String(guildId),
					allowPersonal: policy?.allow_personal ?? true,
					...(await loadPlayabilityInputs({sound, senderId: user.id, guildId, policy})),
				}) !== 'ok'
			)
				throw forbidden();
		} catch {
			throw forbidden();
		}
	}
	if (
		!sound ||
		(sound.state === 'deleted' &&
			sound.retain_until !== null &&
			sound.retain_until.getTime() <= getSoundboardDeps().now())
	)
		throw unknown();
	const reportedUserId = createUserID(sound.creator_id);
	if (reportedUserId === user.id) throw new CannotReportYourselfError();
	const reporterInSourceGuild =
		sound.owner_kind === 'guild' &&
		(await getGuildRepository().getMember(createGuildID(sound.owner_id), user.id)) !== null;
	return {sound, reporter: user, reportedUserId, reporterInSourceGuild};
}
export async function getSoundReportTarget(input: {user: User; soundId: bigint; channelId: bigint | null}) {
	const {sound, reportedUserId} = await resolveSoundReport(input);
	const reported = await getUserRepository().findUnique(reportedUserId);
	if (!reported) throw new UnknownUserError();
	return {
		sound: {
			id: String(sound.sound_id),
			name: sound.name,
			owner_kind: sound.owner_kind,
			owner_id: String(sound.owner_id),
			deleted: sound.state !== 'live',
		},
		reported_user: mapUserToPartialResponse(reported),
	};
}
export function soundReportNoteBody(row: TetatetSoundReportRow & {report_id: bigint}): string {
	const name = JSON.stringify(row.sound_name).replace(
		/[\u0085\u2028\u2029]/g,
		(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
	);
	return [
		`Soundboard sound report (Tetatet #224)`,
		`sound_id: ${row.sound_id}`,
		`sound_name: ${name}`,
		`owner: ${row.owner_kind} ${row.owner_id}`,
		`source_guild_id: ${row.source_guild_id ?? 'none'}`,
		`sound_state_at_report: ${row.sound_state_at_report}`,
		`hash: ${row.hash}`,
		`evidence_key: ${soundboardReportEvidenceKey(row.report_id, row.hash)} (reports bucket)`,
	].join('\n');
}
export async function writeSoundReportNote(row: TetatetSoundReportRow & {report_id: bigint}, now: Date): Promise<void> {
	await getReportRepository().addNote({
		report_id: createReportID(row.report_id),
		note_id: row.pin_id,
		author_id: SYSTEM_USER_ID,
		body: soundReportNoteBody(row),
		created_at: now,
	});
	await reports.setNoteWritten(row.pin_id, now);
}
export async function copySoundReportEvidence(
	row: TetatetSoundReportRow,
	now: Date,
): Promise<'copied' | 'pending' | 'lost' | 'report_gone'> {
	if (row.report_id === null) throw new Error('Unlinked sound report');
	const id = createReportID(row.report_id);
	const storage = getStorageService();
	const sourceKey = soundboardObjectKey(row.hash);
	const destinationKey = soundboardReportEvidenceKey(row.report_id, row.hash);
	if (!(await getReportRepository().getReport(id))) return 'report_gone';
	if (!(await storage.getObjectMetadata(Config.s3.buckets.cdn, sourceKey))) {
		await reports.setEvidenceState(row.pin_id, 'lost', now);
		await sounds.deleteObjectRef(row.hash, row.pin_id);
		Logger.error(
			{report_id: String(id), sound_id: String(row.sound_id), reason: 'source_missing'},
			'Sound report source missing',
		);
		return 'lost';
	}
	try {
		await storage.copyObject({
			sourceBucket: Config.s3.buckets.cdn,
			sourceKey,
			destinationBucket: Config.s3.buckets.reports,
			destinationKey,
			newContentType: 'audio/wav',
		});
		if (!(await storage.getObjectMetadata(Config.s3.buckets.reports, destinationKey))) throw new Error('Copy missing');
	} catch {
		Logger.warn({report_id: String(id), sound_id: String(row.sound_id)}, 'Sound report copy failed');
		return 'pending';
	}
	await reports.setEvidenceState(row.pin_id, 'copied', now);
	try {
		await sounds.deleteObjectRef(row.hash, row.pin_id);
	} catch {
		Logger.warn({report_id: String(id), pin_id: String(row.pin_id)}, 'Sound report pin cleanup failed');
	}
	if (!(await getReportRepository().getReport(id))) {
		try {
			await storage.deleteObject(Config.s3.buckets.reports, destinationKey);
		} catch {
			Logger.warn({report_id: String(id)}, 'Sound report evidence cleanup failed');
		}
		return 'report_gone';
	}
	return 'copied';
}
async function cleanup(row: TetatetSoundReportRow) {
	try {
		await sounds.deleteObjectRef(row.hash, row.pin_id);
		await reports.deleteReportRow(row.pin_id);
	} catch {
		Logger.error({pin_id: String(row.pin_id), sound_id: String(row.sound_id)}, 'Sound report cleanup failed');
	}
}
async function retry(fn: () => Promise<void>): Promise<boolean> {
	for (let i = 0; i < SOUNDBOARD_REPORT_WRITE_ATTEMPTS; i++) {
		try {
			await fn();
			return true;
		} catch {
			if (i + 1 < SOUNDBOARD_REPORT_WRITE_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 100));
		}
	}
	return false;
}
export async function reportSound({
	user,
	ipKey,
	soundId,
	answers,
	submit,
}: {
	user: User;
	ipKey: string | null;
	soundId: bigint;
	answers: SoundboardReportRequest;
	submit: SoundReportSubmit;
}): Promise<ReportResponse> {
	await checkSoundboardIpLimit('mutate', ipKey);
	const {sound, reportedUserId, reporterInSourceGuild} = await resolveSoundReport({
		user,
		soundId,
		channelId: answers.channel_id ? BigInt(answers.channel_id) : null,
	});
	if (sound.state === 'deleting') throw unavailable();
	const now = new Date(getSoundboardDeps().now());
	const deadline = now.getTime() + SOUNDBOARD_REPORT_PIN_DAYS * 86400000;
	const pinUntil = new Date(
		sound.state === 'deleted' && sound.retain_until ? Math.min(deadline, sound.retain_until.getTime()) : deadline,
	);
	let pinId: bigint;
	try {
		pinId = await getSnowflakeService().generate();
	} catch {
		throw unavailable();
	}
	let row: TetatetSoundReportRow | null = null;
	try {
		await retryLock(objectLockKey(sound.hash), 30, async () => {
			if (!(await getStorageService().getObjectMetadata(Config.s3.buckets.cdn, soundboardObjectKey(sound.hash))))
				throw unknown();
			const refs = await sounds.listObjectRefs(sound.hash);
			let draws = 1;
			while (refs.some((ref) => ref.sound_id === pinId)) {
				if (draws++ >= 3) throw unavailable();
				pinId = await getSnowflakeService().generate();
			}
			const candidate: TetatetSoundReportRow = {
				pin_id: pinId,
				report_id: null,
				sound_id: sound.sound_id,
				sound_name: sound.name,
				sound_state_at_report: sound.state === 'live' ? 'live' : 'deleted',
				owner_kind: sound.owner_kind,
				owner_id: sound.owner_id,
				source_guild_id: sound.owner_kind === 'guild' ? sound.owner_id : null,
				hash: sound.hash,
				reporter_id: user.id,
				reported_user_id: reportedUserId,
				pin_until: pinUntil,
				evidence_state: 'pending',
				note_written: false,
				created_at: now,
				updated_at: now,
			};
			await reports.insertReportRow(candidate);
			row = candidate;
			await sounds.upsertObjectRef({hash: sound.hash, sound_id: pinId, retain_until: pinUntil, pending_since: null});
		});
	} catch (error) {
		if (row) await cleanup(row);
		if (error instanceof SoundboardError && error.code === SoundboardErrorCodes.UNKNOWN_SOUND) throw error;
		throw unavailable();
	}
	const savedRow = row as unknown as TetatetSoundReportRow;
	let response: ReportResponse;
	try {
		const {channel_id: _channel, ...flow} = answers;
		response = await submit({
			...flow,
			user_id: reportedUserId,
			guild_id: reporterInSourceGuild ? sound.owner_id : undefined,
		});
	} catch (error) {
		await cleanup(savedRow);
		throw error;
	}
	const reportId = BigInt(response.report_id);
	try {
		if (!(await getReportRepository().getReport(createReportID(reportId)))) {
			await cleanup(savedRow);
			return response;
		}
	} catch {
		Logger.error(
			{report_id: String(reportId), pin_id: String(pinId), sound_id: String(soundId), reason: 'stored_check_failed'},
			'Sound report stored check failed',
		);
		return response;
	}
	if (!(await retry(() => reports.linkReport(pinId, reportId, now)))) {
		Logger.error(
			{report_id: String(reportId), pin_id: String(pinId), sound_id: String(soundId)},
			'Sound report link failed',
		);
		return response;
	}
	const linked = {...savedRow, report_id: reportId};
	if (!(await retry(() => writeSoundReportNote(linked, now))))
		Logger.error({report_id: String(reportId), pin_id: String(pinId)}, 'Sound report note failed');
	try {
		const result = await copySoundReportEvidence(linked, now);
		Logger.info({report_id: String(reportId), pin_id: String(pinId), result}, 'Sound report evidence');
	} catch {
		Logger.warn(
			{report_id: String(reportId), pin_id: String(pinId), sound_id: String(soundId)},
			'Sound report evidence failed',
		);
	}
	return response;
}
