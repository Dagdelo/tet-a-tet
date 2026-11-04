// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createReportID, createUserID, type ReportID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {fetchOne, upsertOne} from '@app/api/database/CassandraQueryExecution';
import {defineTable} from '@app/api/database/CassandraTableDsl';
import {EnforcementDecisionRepository} from '@app/api/enforcement/EnforcementDecisionRepository';
import {getReportFlowResponse} from '@app/api/report/flows/ReportFlowRegistry';
import {deleteReportNow} from '@app/api/report/ReportDeletion';
import {ReportRepository} from '@app/api/report/ReportRepository';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {HTTP_STATUS} from '@app/api/test/TestConstants';
import {createBuilder} from '@app/api/test/TestRequestBuilder';
import {processReportRetention, REPORT_COMPLAINT_WINDOW_DAYS} from '@app/api/worker/tasks/ExpireReportSnapshots';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

const BUCKET = Config.s3.buckets.reports;
const DAY = 24 * 60 * 60 * 1000;
const HASH = 'a'.repeat(64);
const sideRows = defineTable<{pin_id: bigint; report_id: bigint; evidence_state: string}, 'pin_id'>({
	name: 'tetatet_sound_report',
	columns: ['pin_id', 'report_id', 'evidence_state'],
	primaryKey: ['pin_id'],
});

describe('soundboard report evidence deletion', () => {
	let harness: ApiTestHarness;
	let repository: ReportRepository;
	let now: Date;

	beforeEach(async () => {
		harness = await createApiTestHarness({search: 'enabled'});
		repository = new ReportRepository();
		now = new Date(Date.now() + 1000);
	});
	afterEach(async () => {
		await harness?.shutdown();
	});

	async function report(): Promise<ReportID> {
		const reporter = await createTestAccount(harness);
		const target = await createTestAccount(harness);
		const response = await createBuilder<{report_id: string}>(harness, reporter.token)
			.post('/reports/flows/user/submissions')
			.body({
				user_id: target.userId,
				revision_hash: getReportFlowResponse('user', 'in_app', 'en-US').revision_hash,
				steps: [
					{screen_id: 'profile_intro'},
					{screen_id: 'profile_parts', item_ids: ['name']},
					{screen_id: 'root_user', option_id: 'spam'},
					{screen_id: 'spam_profile', option_id: 'spam_profile'},
				],
			})
			.expect(HTTP_STATUS.OK)
			.execute();
		return createReportID(BigInt(response.report_id));
	}
	async function put(key: string, modified = new Date(now.getTime() - 1000)) {
		await harness.storageService.uploadObject({bucket: BUCKET, key, body: new Uint8Array([1])});
		harness.storageService.setObjectLastModified(BUCKET, key, modified);
	}
	function clip(id: ReportID) {
		return `reports/${id}/soundboard/${HASH}.wav`;
	}
	function deps() {
		return {reportRepository: repository, storageService: harness.storageService, reportSearchService: null};
	}
	async function resolve(id: ReportID, outcome: 'removed' | 'no_violation') {
		await repository.resolveReport(id, createUserID(1n), null, null, outcome);
	}
	function retention(at: Date, dryRun = false) {
		return processReportRetention(
			{...deps(), decisionRepository: new EnforcementDecisionRepository()},
			{now: at, dryRun, policy: {retentionDays: 365}},
		);
	}

	it('deletes profile and clip for one report while keeping the same hash on another', async () => {
		const first = await report();
		const second = await report();
		const profile = `reports/${first}/profile/x`;
		await put(profile);
		await put(clip(first));
		await put(clip(second));
		const result = await deleteReportNow(deps(), first, now);
		expect(result.objectsDeleted).toBe(2);
		expect(harness.storageService.hasObject(BUCKET, profile)).toBe(false);
		expect(harness.storageService.hasObject(BUCKET, clip(first))).toBe(false);
		expect(harness.storageService.hasObject(BUCKET, clip(second))).toBe(true);
		expect(await repository.getReport(second)).not.toBeNull();
	});

	it('deletes the clip with a report past retention', async () => {
		const id = await report();
		await resolve(id, 'removed');
		await put(clip(id));
		const result = await retention(new Date(now.getTime() + 366 * DAY));
		expect(result).toMatchObject({deleted: 1, objectsDeleted: 1, failed: 0});
		expect(await repository.getReport(id)).toBeNull();
		expect(harness.storageService.hasObject(BUCKET, clip(id))).toBe(false);
	});

	it('clears the clip and profile context while preserving the report and side row', async () => {
		const id = await report();
		expect((await repository.getReport(id))?.reportedProfileSnapshot).not.toBeNull();
		await resolve(id, 'no_violation');
		await put(clip(id));
		const row = {pin_id: 42n, report_id: BigInt(id), evidence_state: 'copied'};
		await upsertOne(sideRows.upsertAll(row));
		const result = await retention(new Date(now.getTime() + (REPORT_COMPLAINT_WINDOW_DAYS + 1) * DAY));
		expect(result).toMatchObject({contextCleared: 1, objectsDeleted: 1, failed: 0});
		const saved = await repository.getReport(id);
		expect(saved).not.toBeNull();
		expect(saved?.reportedProfileSnapshot).toBeNull();
		expect(harness.storageService.hasObject(BUCKET, clip(id))).toBe(false);
		expect(
			await fetchOne(sideRows.select({where: sideRows.where.eq('pin_id'), limit: 1}).bind({pin_id: row.pin_id})),
		).toEqual(row);
	});

	it('counts and keeps the clip in a dry run', async () => {
		const id = await report();
		await resolve(id, 'removed');
		await put(clip(id));
		const result = await retention(new Date(now.getTime() + 366 * DAY), true);
		expect(result).toMatchObject({deleted: 1, objectsDeleted: 1, failed: 0});
		expect(await repository.getReport(id)).not.toBeNull();
		expect(harness.storageService.hasObject(BUCKET, clip(id))).toBe(true);
	});

	it.each([0, 1])('keeps a clip written %i ms at or after the run time', async (offset) => {
		const id = await report();
		await put(clip(id), new Date(now.getTime() + offset));
		const result = await deleteReportNow(deps(), id, now);
		expect(result).toMatchObject({objectsDeleted: 0, sharedObjectsKept: 1});
		expect(await repository.getReport(id)).toBeNull();
		expect(harness.storageService.hasObject(BUCKET, clip(id))).toBe(true);
	});
});
