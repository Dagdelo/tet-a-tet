// SPDX-License-Identifier: AGPL-3.0-or-later
import {createReportID, createUserID} from '@app/api/BrandedTypes';
import {setCassandraQueryExecutorForTesting} from '@app/api/database/CassandraQueryExecution';
import {ReportRepository} from '@app/api/report/ReportRepository';
import {InMemoryCassandraQueryExecutor} from '@app/api/test/InMemoryCassandraQueryExecutor';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {SoundboardReportRepository} from '../SoundboardReportRepository';
import type {TetatetSoundReportRow} from '../SoundboardTables';

describe('soundboard report repository', () => {
	const repo = new SoundboardReportRepository();
	const now = new Date('2026-01-01T00:00:00Z');
	const row = (pin_id: bigint): TetatetSoundReportRow => ({
		pin_id,
		report_id: null,
		sound_id: 2n,
		sound_name: 'sound',
		sound_state_at_report: 'live',
		owner_kind: 'guild',
		owner_id: 3n,
		source_guild_id: 3n,
		hash: 'hash',
		reporter_id: 4n,
		reported_user_id: 5n,
		pin_until: now,
		evidence_state: 'pending',
		note_written: false,
		created_at: now,
		updated_at: now,
	});
	beforeEach(() => setCassandraQueryExecutorForTesting(new InMemoryCassandraQueryExecutor()));
	afterEach(() => setCassandraQueryExecutorForTesting(null));
	it('inserts, reads and deletes an unlinked row', async () => {
		await repo.insertReportRow(row(1n));
		expect(await repo.getReportRow(1n)).toEqual(row(1n));
		await repo.deleteReportRow(1n);
		expect(await repo.getReportRow(1n)).toBeNull();
	});
	it('patches only the requested field and timestamp', async () => {
		await repo.insertReportRow(row(1n));
		let before = (await repo.getReportRow(1n))!;
		const later = new Date(now.getTime() + 1000);
		await repo.linkReport(1n, 7n, later);
		expect(await repo.getReportRow(1n)).toEqual({...before, report_id: 7n, updated_at: later});
		before = (await repo.getReportRow(1n))!;
		await repo.setEvidenceState(1n, 'copied', later);
		expect(await repo.getReportRow(1n)).toEqual({...before, evidence_state: 'copied', updated_at: later});
		before = (await repo.getReportRow(1n))!;
		await repo.setNoteWritten(1n, later);
		expect(await repo.getReportRow(1n)).toEqual({...before, note_written: true, updated_at: later});
	});
	it('scans 1200 rows across three pages without duplicates', async () => {
		for (let i = 0; i < 1200; i++) await repo.insertReportRow(row(BigInt(i)));
		let pageState: string | null = null;
		const ids: Array<bigint> = [];
		const sizes: Array<number> = [];
		do {
			const page = await repo.listReportRowsPage(pageState);
			sizes.push(page.rows.length);
			ids.push(...page.rows.map((entry) => entry.pin_id));
			pageState = page.pageState;
		} while (pageState !== null);
		expect(sizes).toEqual([500, 500, 200]);
		expect(new Set(ids).size).toBe(1200);
	});
	it('reads upstream user report reservations', async () => {
		const reservation = {
			reporter_id: createUserID(4n),
			reported_user_id: createUserID(5n),
			report_id: createReportID(6n),
			reported_at: now,
		};
		expect(await new ReportRepository().reserveUserReportByReporter(reservation)).toBe(true);
		expect(await repo.getUserReportReservation(reservation.reporter_id, reservation.reported_user_id)).toEqual(
			reservation,
		);
		expect(await repo.getUserReportReservation(reservation.reporter_id, createUserID(7n))).toBeNull();
	});
});
