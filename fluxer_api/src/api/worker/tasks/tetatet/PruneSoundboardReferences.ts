// SPDX-License-Identifier: AGPL-3.0-or-later

import {createGuildID, createReportID, createUserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {Logger} from '@app/api/Logger';
import {getReportRepository, getStorageService} from '@app/api/middleware/ServiceSingletons';
import {forEachStoredReport} from '@app/api/report/ReportDeletion';
import {type IARSubmission, ReportType} from '@app/api/report/ReportModels';
import {blockLockKey, soundboardReportEvidenceKey} from '@app/api/tetatet/soundboard/SoundboardKeys';
import {SoundboardReferenceRepository} from '@app/api/tetatet/soundboard/SoundboardReferenceRepository';
import {SoundboardReportRepository} from '@app/api/tetatet/soundboard/SoundboardReportRepository';
import {copySoundReportEvidence, writeSoundReportNote} from '@app/api/tetatet/soundboard/SoundboardReportService';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {getSoundboardDeps} from '@app/api/tetatet/soundboard/SoundboardServices';
import {
	isIndexRowExpired,
	SoundboardSuggestionRepository,
} from '@app/api/tetatet/soundboard/SoundboardSuggestionRepository';
import {isSuggesterMember, withdrawSuggestionAsSystem} from '@app/api/tetatet/soundboard/SoundboardSuggestionService';
import type {TetatetSoundReportRow} from '@app/api/tetatet/soundboard/SoundboardTables';
import {pruneUserReferences} from '@app/api/tetatet/soundboard/SoundboardUserStateService';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import {
	SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS,
	SOUNDBOARD_REPORT_UNLINKED_GRACE_MINUTES,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

export async function runPruneSoundboardReferences(now = new Date()): Promise<void> {
	const {guildRepository} = getWorkerDependencies();
	const {kv} = getSoundboardDeps();
	const refs = new SoundboardReferenceRepository();
	const sounds = new SoundboardRepository();
	const counts = {
		users: 0,
		favoritesRemoved: 0,
		pinsCleared: 0,
		pinScopesRemoved: 0,
		guilds: 0,
		blocksRemoved: 0,
		suggestionIndexRemoved: 0,
		suggestionsWithdrawn: 0,
		skipped: 0,
		errors: 0,
		reportRowsLinked: 0,
		reportRowsRemoved: 0,
		notesWritten: 0,
		evidenceCopied: 0,
		evidencePending: 0,
		evidenceLost: 0,
		evidenceCleared: 0,
		reportRowErrors: 0,
	};
	for (const userId of await refs.listReferenceUserIds()) {
		try {
			counts.users++;
			const result = await pruneUserReferences(userId);
			counts.favoritesRemoved += result.favoritesRemoved;
			counts.pinsCleared += result.pinsCleared;
			counts.pinScopesRemoved += result.pinScopesRemoved;
			if (result.skipped) counts.skipped++;
		} catch (err) {
			counts.errors++;
			Logger.error({err, user_id: String(userId)}, 'Soundboard user reference prune failed');
		}
	}
	for (const guildId of await refs.listBlockGuildIds()) {
		try {
			counts.guilds++;
			const result = await kv.withLock(
				blockLockKey(String(guildId)),
				SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS,
				async () => {
					const guild = await guildRepository.findUnique(createGuildID(guildId));
					let removed = 0;
					for (const block of await refs.listBlocks(guildId)) {
						const sound = guild ? await sounds.getSound(block.sound_id) : null;
						if (!sound || sound.state === 'deleted') {
							await refs.deleteBlock(guildId, block.sound_id);
							removed++;
						}
					}
					return removed;
				},
			);
			if (result.locked) counts.blocksRemoved += result.value;
			else counts.skipped++;
		} catch (err) {
			counts.errors++;
			Logger.error({err, guild_id: String(guildId)}, 'Soundboard block prune failed');
		}
	}
	const suggestions = new SoundboardSuggestionRepository();
	for (const userId of await suggestions.listIndexUserIds()) {
		try {
			for (const index of await suggestions.listIndexForUser(userId)) {
				try {
					const sound = await sounds.getSound(index.sound_id);
					if (sound && (sound.approval !== 'pending' || sound.state !== 'pending')) {
						await suggestions.deleteIndex(userId, index.sound_id);
						counts.suggestionIndexRemoved++;
					} else if (!sound) {
						if (isIndexRowExpired(index, now.getTime())) {
							await suggestions.deleteIndex(userId, index.sound_id);
							counts.suggestionIndexRemoved++;
						} else counts.skipped++;
					} else if (
						!(await guildRepository.findUnique(createGuildID(index.guild_id))) ||
						!(await isSuggesterMember(sound))
					) {
						await withdrawSuggestionAsSystem(index.sound_id, index.guild_id, userId);
						counts.suggestionsWithdrawn++;
					}
				} catch (err) {
					counts.errors++;
					Logger.error(
						{err, user_id: String(userId), sound_id: String(index.sound_id)},
						'Soundboard suggestion prune failed',
					);
				}
			}
		} catch (err) {
			counts.errors++;
			Logger.error({err, user_id: String(userId)}, 'Soundboard suggestion index scan failed');
		}
	}
	const reports = new SoundboardReportRepository();
	const upstream = getReportRepository();
	const storage = getStorageService();
	const grace = SOUNDBOARD_REPORT_UNLINKED_GRACE_MINUTES * 60_000;
	const linkedIds = new Set<bigint>();
	const unlinked: Array<{row: TetatetSoundReportRow; candidates: Array<bigint>; needsScan: boolean}> = [];
	const matches = (row: TetatetSoundReportRow, report: IARSubmission) =>
		report.reportType === ReportType.USER &&
		report.reporterId === row.reporter_id &&
		report.reportedUserId === row.reported_user_id &&
		report.reportedAt.getTime() >= row.created_at.getTime() &&
		report.reportedAt.getTime() <= row.created_at.getTime() + grace;
	const remove = async (row: TetatetSoundReportRow) => {
		if (row.report_id !== null)
			await storage.deleteObject(Config.s3.buckets.reports, soundboardReportEvidenceKey(row.report_id, row.hash));
		await sounds.deleteObjectRef(row.hash, row.pin_id);
		await reports.deleteReportRow(row.pin_id);
		counts.reportRowsRemoved++;
	};
	const process = async (row: TetatetSoundReportRow & {report_id: bigint}) => {
		if (!(await upstream.getReport(createReportID(row.report_id)))) {
			await remove(row);
			return;
		}
		if (!row.note_written) {
			await writeSoundReportNote(row, now);
			counts.notesWritten++;
		}
		if (row.evidence_state === 'pending') {
			if (now.getTime() >= row.pin_until.getTime()) {
				await reports.setEvidenceState(row.pin_id, 'lost', now);
				await sounds.deleteObjectRef(row.hash, row.pin_id);
				Logger.error(
					{report_id: String(row.report_id), sound_id: String(row.sound_id), reason: 'pin_expired'},
					'Sound report pin expired',
				);
				counts.evidenceLost++;
			} else {
				const result = await copySoundReportEvidence(row, now);
				if (result === 'report_gone') await remove(row);
				else if (result === 'copied') counts.evidenceCopied++;
				else if (result === 'lost') counts.evidenceLost++;
				else counts.evidencePending++;
			}
		} else {
			if (
				row.evidence_state === 'copied' &&
				!(await storage.getObjectMetadata(
					Config.s3.buckets.reports,
					soundboardReportEvidenceKey(row.report_id, row.hash),
				))
			) {
				await reports.setEvidenceState(row.pin_id, 'cleared', now);
				counts.evidenceCleared++;
			}
			await sounds.deleteObjectRef(row.hash, row.pin_id);
		}
	};
	const isolated = async (row: TetatetSoundReportRow, fn: () => Promise<void>) => {
		try {
			await fn();
		} catch (err) {
			counts.reportRowErrors++;
			Logger.error(
				{err, pin_id: String(row.pin_id), report_id: row.report_id === null ? null : String(row.report_id)},
				'Sound report prune failed',
			);
		}
	};
	let pageState: string | null = null;
	do {
		const page = await reports.listReportRowsPage(pageState);
		pageState = page.pageState;
		for (const row of page.rows) {
			if (row.report_id !== null) {
				linkedIds.add(row.report_id);
				await isolated(row, () => process({...row, report_id: row.report_id!}));
			} else if (now.getTime() - row.created_at.getTime() >= grace) {
				await isolated(row, async () => {
					const reservation = await reports.getUserReportReservation(
						createUserID(row.reporter_id),
						createUserID(row.reported_user_id),
					);
					let candidate: IARSubmission | null = null;
					if (
						reservation &&
						reservation.reported_at.getTime() >= row.created_at.getTime() &&
						reservation.reported_at.getTime() <= row.created_at.getTime() + grace
					)
						candidate = await upstream.getReport(createReportID(reservation.report_id));
					const candidates = candidate && matches(row, candidate) ? [candidate.reportId] : [];
					unlinked.push({row, candidates, needsScan: candidates.length === 0});
				});
			}
		}
	} while (pageState !== null);
	const unresolved = unlinked.filter((item) => item.needsScan || item.candidates.some((id) => linkedIds.has(id)));
	if (unresolved.length) {
		try {
			for (const item of unresolved) item.candidates = [];
			await forEachStoredReport(upstream, (report) => {
				if (!linkedIds.has(report.reportId))
					for (const item of unresolved) if (matches(item.row, report)) item.candidates.push(report.reportId);
			});
		} catch (err) {
			counts.reportRowErrors++;
			Logger.error({err}, 'Sound report scan failed');
			// A reservation match may also be a candidate for an unresolved row.
			// Leave both for a complete scan so a failed scan cannot hide ambiguity.
			unlinked.length = 0;
		}
	}
	for (const item of unlinked) {
		await isolated(item.row, async () => {
			const candidates = item.candidates.filter((id) => !linkedIds.has(id));
			const shared = candidates.some((id) => unlinked.some((other) => other !== item && other.candidates.includes(id)));
			if (candidates.length !== 1 || shared) {
				Logger.error(
					{
						pin_id: String(item.row.pin_id),
						sound_id: String(item.row.sound_id),
						reporter_id: String(item.row.reporter_id),
						reported_user_id: String(item.row.reported_user_id),
						reason: candidates.length > 1 || shared ? 'ambiguous' : 'unlinked',
						report_ids: candidates.map(String),
					},
					'Unlinked sound report removed',
				);
				await remove(item.row);
				return;
			}
			const reportId = candidates[0]!;
			await reports.linkReport(item.row.pin_id, reportId, now);
			counts.reportRowsLinked++;
			await process({...item.row, report_id: reportId});
		});
	}
	Logger.info(counts, 'Pruned soundboard references');
}

const prune: WorkerTaskHandler = async () => {
	await runPruneSoundboardReferences();
};
export default prune;
