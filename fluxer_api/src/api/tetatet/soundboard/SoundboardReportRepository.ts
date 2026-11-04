// SPDX-License-Identifier: AGPL-3.0-or-later

import type {UserID} from '@app/api/BrandedTypes';
import {deleteOneOrMany, fetchOne, fetchPage, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import type {UserReportSubmissionByReporterRow} from '@app/api/database/types/ReportTypes';
import {UserReportSubmissionsByReporter} from '@app/api/Tables';
import {
	SOUNDBOARD_REPORT_SCAN_PAGE_SIZE,
	type SoundboardReportEvidenceState,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {TetatetSoundReport, type TetatetSoundReportRow} from './SoundboardTables';

const reportRow = TetatetSoundReport.select({where: TetatetSoundReport.where.eq('pin_id'), limit: 1});
const reportRows = TetatetSoundReport.select({});
const reservation = UserReportSubmissionsByReporter.select({
	where: [
		UserReportSubmissionsByReporter.where.eq('reporter_id'),
		UserReportSubmissionsByReporter.where.eq('reported_user_id'),
	],
	limit: 1,
});

export class SoundboardReportRepository {
	getReportRow(pinId: bigint) {
		return fetchOne<TetatetSoundReportRow>(reportRow.bind({pin_id: pinId}));
	}
	async insertReportRow(row: TetatetSoundReportRow) {
		await upsertOne(TetatetSoundReport.upsertAll(row));
	}
	async deleteReportRow(pinId: bigint) {
		await deleteOneOrMany(TetatetSoundReport.deleteByPk({pin_id: pinId}));
	}
	async linkReport(pinId: bigint, reportId: bigint, now: Date) {
		await upsertOne(
			TetatetSoundReport.patchByPk({pin_id: pinId}, {report_id: Db.set(reportId), updated_at: Db.set(now)}),
		);
	}
	async setEvidenceState(pinId: bigint, state: SoundboardReportEvidenceState, now: Date) {
		await upsertOne(
			TetatetSoundReport.patchByPk({pin_id: pinId}, {evidence_state: Db.set(state), updated_at: Db.set(now)}),
		);
	}
	async setNoteWritten(pinId: bigint, now: Date) {
		await upsertOne(
			TetatetSoundReport.patchByPk({pin_id: pinId}, {note_written: Db.set(true), updated_at: Db.set(now)}),
		);
	}
	listReportRowsPage(
		pageState: string | null,
	): Promise<{rows: Array<TetatetSoundReportRow>; pageState: string | null}> {
		return fetchPage(reportRows.bind({}), undefined, {pageSize: SOUNDBOARD_REPORT_SCAN_PAGE_SIZE, pageState});
	}
	getUserReportReservation(reporterId: UserID, reportedUserId: UserID) {
		return fetchOne<UserReportSubmissionByReporterRow>(
			reservation.bind({reporter_id: reporterId, reported_user_id: reportedUserId}),
		);
	}
}
