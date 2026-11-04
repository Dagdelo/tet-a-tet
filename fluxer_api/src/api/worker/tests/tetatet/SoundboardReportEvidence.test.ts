// SPDX-License-Identifier: AGPL-3.0-or-later

import {createReportID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {getGuildRepository, getReportRepository} from '@app/api/middleware/ServiceSingletons';
import {deleteReportNow} from '@app/api/report/ReportDeletion';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {soundboardObjectKey, soundboardReportEvidenceKey} from '@app/api/tetatet/soundboard/SoundboardKeys';
import {SoundboardReportRepository} from '@app/api/tetatet/soundboard/SoundboardReportRepository';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {registerSoundboardRoutes} from '@app/api/tetatet/soundboard/SoundboardRoutes';
import {setupGuildCall} from '@app/api/tetatet/soundboard/testing/SoundboardCallGateway';
import {reportSoundBody} from '@app/api/tetatet/soundboard/testing/SoundboardReportFixtures';
import {
	installSoundboardTestServices,
	resetSoundboardTestServices,
} from '@app/api/tetatet/soundboard/testing/SoundboardTestServices';
import {runPruneSoundboardReferences} from '@app/api/worker/tasks/tetatet/PruneSoundboardReferences';
import {runSweepSoundboardObjects} from '@app/api/worker/tasks/tetatet/SweepSoundboardObjects';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {afterEach, expect, it, vi} from 'vitest';

afterEach(() => {
	vi.restoreAllMocks();
	clearWorkerDependencies();
	resetSoundboardTestServices();
});

async function fixture(failCopy = true) {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	const services = await installSoundboardTestServices(harness);
	setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
	const call = await setupGuildCall(harness);
	const listener = call.members[1];
	await services.kv.writeReceipts([listener.userId], call.sound.id);
	harness.storageService.configure({shouldFailCopy: failCopy});
	const response = await harness.requestJson({
		path: `/tetatet/soundboard/sounds/${call.sound.id}/report`,
		method: 'POST',
		headers: {authorization: listener.token},
		body: reportSoundBody(),
	});
	expect(response.status).toBe(201);
	const {report_id} = (await response.json()) as {report_id: string};
	const reports = new SoundboardReportRepository();
	const row = (await reports.listReportRowsPage(null)).rows.find((r) => r.report_id === BigInt(report_id))!;
	return {harness, reports, row, id: createReportID(BigInt(report_id)), sounds: new SoundboardRepository()};
}

it('retries pending copies and clears a missing copied clip once', async () => {
	const f = await fixture();
	try {
		const info = vi.spyOn(sharedTestLogger, 'info');
		f.harness.storageService.configure({shouldFailCopy: false});
		await runPruneSoundboardReferences();
		expect((await f.reports.getReportRow(f.row.pin_id))?.evidence_state).toBe('copied');
		const key = soundboardReportEvidenceKey(f.id, f.row.hash);
		expect(await f.harness.storageService.getObjectMetadata(Config.s3.buckets.reports, key)).not.toBeNull();
		expect((await f.sounds.listObjectRefs(f.row.hash)).some((ref) => ref.sound_id === f.row.pin_id)).toBe(false);
		expect(info).toHaveBeenLastCalledWith(expect.objectContaining({evidenceCopied: 1}), 'Pruned soundboard references');
		await f.harness.storageService.deleteObject(Config.s3.buckets.reports, key);
		await runPruneSoundboardReferences();
		expect((await f.reports.getReportRow(f.row.pin_id))?.evidence_state).toBe('cleared');
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({evidenceCleared: 1}),
			'Pruned soundboard references',
		);
		await runPruneSoundboardReferences();
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({evidenceCleared: 0, evidenceCopied: 0}),
			'Pruned soundboard references',
		);
	} finally {
		await f.harness.shutdown();
	}
});

it.each(['pin_expired', 'source_missing'])('marks pending evidence lost on %s', async (reason) => {
	const f = await fixture();
	try {
		const error = vi.spyOn(sharedTestLogger, 'error');
		if (reason === 'source_missing')
			await f.harness.storageService.deleteObject(Config.s3.buckets.cdn, soundboardObjectKey(f.row.hash));
		await runPruneSoundboardReferences(reason === 'pin_expired' ? new Date(f.row.pin_until.getTime() + 1) : new Date());
		expect((await f.reports.getReportRow(f.row.pin_id))?.evidence_state).toBe('lost');
		expect((await f.sounds.listObjectRefs(f.row.hash)).some((ref) => ref.sound_id === f.row.pin_id)).toBe(false);
		expect(error).toHaveBeenCalledWith(expect.objectContaining({reason}), expect.any(String));
	} finally {
		await f.harness.shutdown();
	}
});

it('removes a deleted report and its remaining pin', async () => {
	const f = await fixture();
	try {
		await deleteReportNow(
			{reportRepository: getReportRepository(), storageService: f.harness.storageService, reportSearchService: null},
			f.id,
			new Date(Date.now() + 1000),
		);
		await runPruneSoundboardReferences();
		expect(await f.reports.getReportRow(f.row.pin_id)).toBeNull();
		expect((await f.sounds.listObjectRefs(f.row.hash)).some((ref) => ref.sound_id === f.row.pin_id)).toBe(false);
	} finally {
		await f.harness.shutdown();
	}
});

it('recovers an unlinked report and retries its note', async () => {
	const f = await fixture();
	try {
		await f.reports.insertReportRow({
			...f.row,
			report_id: null,
			note_written: false,
			created_at: new Date(f.row.created_at.getTime() - 9 * 60_000),
		});
		f.harness.storageService.configure({shouldFailCopy: false});
		const info = vi.spyOn(sharedTestLogger, 'info');
		await runPruneSoundboardReferences(new Date(f.row.created_at.getTime() + 2 * 60_000));
		expect(await f.reports.getReportRow(f.row.pin_id)).toMatchObject({
			report_id: f.id,
			note_written: true,
			evidence_state: 'copied',
		});
		expect(await getReportRepository().listNotes(f.id)).toHaveLength(1);
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({reportRowsLinked: 1, notesWritten: 1, evidenceCopied: 1}),
			'Pruned soundboard references',
		);
	} finally {
		await f.harness.shutdown();
	}
});

it('uses the report scan after reservation expiry and respects the grace window', async () => {
	const f = await fixture();
	try {
		await f.reports.insertReportRow({...f.row, report_id: null, note_written: false});
		const reservation = vi
			.spyOn(SoundboardReportRepository.prototype, 'getUserReportReservation')
			.mockResolvedValue(null);
		const scan = vi.spyOn(getReportRepository(), 'listAllReportsPaginated');
		await runPruneSoundboardReferences(new Date(f.row.created_at.getTime() + 5 * 60_000));
		expect((await f.reports.getReportRow(f.row.pin_id))?.report_id).toBeNull();
		expect(scan).not.toHaveBeenCalled();
		f.harness.storageService.configure({shouldFailCopy: false});
		await runPruneSoundboardReferences(new Date(f.row.created_at.getTime() + 30 * 3600_000));
		expect(reservation).toHaveBeenCalled();
		expect(scan).toHaveBeenCalled();
		expect(await f.reports.getReportRow(f.row.pin_id)).toMatchObject({
			report_id: f.id,
			evidence_state: 'copied',
			note_written: true,
		});
	} finally {
		await f.harness.shutdown();
	}
});

it('leaves unresolved rows after a scan failure and retries abandoned pin cleanup', async () => {
	const f = await fixture();
	try {
		const old = new Date(Date.now() - 11 * 60_000);
		await f.reports.insertReportRow({...f.row, report_id: null, created_at: old, reporter_id: 99n});
		const info = vi.spyOn(sharedTestLogger, 'info');
		vi.spyOn(getReportRepository(), 'listAllReportsPaginated').mockRejectedValueOnce(new Error('scan failed'));
		await runPruneSoundboardReferences();
		expect(await f.reports.getReportRow(f.row.pin_id)).not.toBeNull();
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({reportRowErrors: 1}),
			'Pruned soundboard references',
		);
		vi.spyOn(SoundboardRepository.prototype, 'deleteObjectRef').mockRejectedValueOnce(new Error('pin failed'));
		await runPruneSoundboardReferences();
		expect(await f.reports.getReportRow(f.row.pin_id)).not.toBeNull();
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({reportRowErrors: 1}),
			'Pruned soundboard references',
		);
		await runPruneSoundboardReferences();
		expect(await f.reports.getReportRow(f.row.pin_id)).toBeNull();
	} finally {
		await f.harness.shutdown();
	}
});

it('removes both unlinked rows when they match the same report', async () => {
	const f = await fixture();
	try {
		const row = {...f.row, report_id: null, created_at: new Date(f.row.created_at.getTime() - 9 * 60_000)};
		await f.reports.insertReportRow(row);
		await f.reports.insertReportRow({...row, pin_id: row.pin_id + 1n});
		const error = vi.spyOn(sharedTestLogger, 'error');
		await runPruneSoundboardReferences(new Date(f.row.created_at.getTime() + 2 * 60_000));
		expect(await f.reports.getReportRow(row.pin_id)).toBeNull();
		expect(await f.reports.getReportRow(row.pin_id + 1n)).toBeNull();
		expect(
			(error.mock.calls as unknown as Array<[{reason?: string}]>).filter(([data]) => data.reason === 'ambiguous'),
		).toHaveLength(2);
	} finally {
		await f.harness.shutdown();
	}
});

it('visits all report pages and isolates row failures', async () => {
	const f = await fixture();
	try {
		const now = new Date(f.row.pin_until.getTime() + 1);
		for (let i = 1; i <= 1200; i++) await f.reports.insertReportRow({...f.row, pin_id: f.row.pin_id + BigInt(i)});
		const original = SoundboardReportRepository.prototype.setEvidenceState;
		vi.spyOn(SoundboardReportRepository.prototype, 'setEvidenceState').mockImplementation(async (pinId, state, at) => {
			if (pinId === f.row.pin_id) throw new Error('row failure');
			return original.call(f.reports, pinId, state, at);
		});
		const info = vi.spyOn(sharedTestLogger, 'info');
		const error = vi.spyOn(sharedTestLogger, 'error');
		await runPruneSoundboardReferences(now);
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({evidenceLost: 1200, reportRowErrors: 1}),
			'Pruned soundboard references',
		);
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({pin_id: String(f.row.pin_id), report_id: String(f.id)}),
			'Sound report prune failed',
		);
	} finally {
		await f.harness.shutdown();
	}
}, 30000);

it('removes a late copy after report deletion and clears leftover pins', async () => {
	const f = await fixture(false);
	try {
		await f.sounds.upsertObjectRef({
			hash: f.row.hash,
			sound_id: f.row.pin_id,
			retain_until: f.row.pin_until,
			pending_since: null,
		});
		await runPruneSoundboardReferences();
		expect((await f.sounds.listObjectRefs(f.row.hash)).some((ref) => ref.sound_id === f.row.pin_id)).toBe(false);
		const key = soundboardReportEvidenceKey(f.id, f.row.hash);
		await deleteReportNow(
			{reportRepository: getReportRepository(), storageService: f.harness.storageService, reportSearchService: null},
			f.id,
			new Date(0),
		);
		expect(await f.harness.storageService.getObjectMetadata(Config.s3.buckets.reports, key)).not.toBeNull();
		await runPruneSoundboardReferences();
		expect(await f.harness.storageService.getObjectMetadata(Config.s3.buckets.reports, key)).toBeNull();
		expect(await f.reports.getReportRow(f.row.pin_id)).toBeNull();
	} finally {
		await f.harness.shutdown();
	}
});

it('keeps the row and retries when evidence deletion fails', async () => {
	const f = await fixture(false);
	try {
		await runPruneSoundboardReferences();
		const key = soundboardReportEvidenceKey(f.id, f.row.hash);
		await deleteReportNow(
			{reportRepository: getReportRepository(), storageService: f.harness.storageService, reportSearchService: null},
			f.id,
			new Date(0),
		);
		const info = vi.spyOn(sharedTestLogger, 'info');
		f.harness.storageService.configure({shouldFailDelete: true});
		await runPruneSoundboardReferences();
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({reportRowErrors: 1, reportRowsRemoved: 0}),
			'Pruned soundboard references',
		);
		expect(await f.reports.getReportRow(f.row.pin_id)).not.toBeNull();
		expect(await f.harness.storageService.getObjectMetadata(Config.s3.buckets.reports, key)).not.toBeNull();
		f.harness.storageService.configure({shouldFailDelete: false});
		await runPruneSoundboardReferences();
		expect(await f.harness.storageService.getObjectMetadata(Config.s3.buckets.reports, key)).toBeNull();
		expect(await f.reports.getReportRow(f.row.pin_id)).toBeNull();
	} finally {
		await f.harness.shutdown();
	}
});

it('removes the row when a report disappears during a retry copy', async () => {
	const f = await fixture();
	try {
		f.harness.storageService.configure({shouldFailCopy: false});
		const upstream = getReportRepository();
		const report = (await upstream.getReport(f.id))!;
		vi.spyOn(upstream, 'getReport')
			.mockResolvedValueOnce(report)
			.mockResolvedValueOnce(report)
			.mockResolvedValueOnce(null);
		const info = vi.spyOn(sharedTestLogger, 'info');
		await runPruneSoundboardReferences();
		expect(await f.reports.getReportRow(f.row.pin_id)).toBeNull();
		expect(
			await f.harness.storageService.getObjectMetadata(
				Config.s3.buckets.reports,
				soundboardReportEvidenceKey(f.id, f.row.hash),
			),
		).toBeNull();
		expect(info).toHaveBeenLastCalledWith(
			expect.objectContaining({reportRowsRemoved: 1, evidenceCopied: 0}),
			'Pruned soundboard references',
		);
	} finally {
		await f.harness.shutdown();
	}
});

it('does not link a report already claimed by another side row', async () => {
	const f = await fixture();
	try {
		const orphan = {
			...f.row,
			pin_id: f.row.pin_id + 1n,
			report_id: null,
			created_at: new Date(f.row.created_at.getTime() - 9 * 60_000),
		};
		await f.reports.insertReportRow(orphan);
		const error = vi.spyOn(sharedTestLogger, 'error');
		await runPruneSoundboardReferences(new Date(f.row.created_at.getTime() + 2 * 60_000));
		expect(await f.reports.getReportRow(orphan.pin_id)).toBeNull();
		expect(await f.reports.getReportRow(f.row.pin_id)).not.toBeNull();
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({reason: 'unlinked', pin_id: String(orphan.pin_id)}),
			expect.any(String),
		);
	} finally {
		await f.harness.shutdown();
	}
});

it.each([true, false])('handles the deleted sound retention deadline when copy succeeds: %s', async (copy) => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({guildRepository: getGuildRepository(), storageService: harness.storageService});
		const call = await setupGuildCall(harness);
		const day = 86_400_000,
			start = Date.now();
		services.setNow(start);
		await services.kv.writeReceipts([call.members[1].userId], call.sound.id);
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/@me/sounds/${call.sound.id}`,
					method: 'DELETE',
					headers: {authorization: call.sender.token},
				})
			).status,
		).toBe(204);
		services.setNow(start + 5 * day);
		harness.storageService.configure({shouldFailCopy: true});
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/sounds/${call.sound.id}/report`,
					method: 'POST',
					headers: {authorization: call.members[1].token},
					body: reportSoundBody(),
				})
			).status,
		).toBe(201);
		const reports = new SoundboardReportRepository();
		const row = (await reports.listReportRowsPage(null)).rows[0];
		expect(row.pin_until.getTime()).toBe(start + 30 * day);
		if (copy) {
			harness.storageService.configure({shouldFailCopy: false});
			await runPruneSoundboardReferences(new Date(start + 6 * day));
		}
		services.setNow(start + 30 * day + 1);
		await runSweepSoundboardObjects(new Date(start + 30 * day + 1));
		expect(
			await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardObjectKey(row.hash)),
		).toBeNull();
		await runPruneSoundboardReferences(new Date(start + 30 * day + 1));
		expect((await reports.getReportRow(row.pin_id))?.evidence_state).toBe(copy ? 'copied' : 'lost');
		if (copy)
			expect(
				await harness.storageService.getObjectMetadata(
					Config.s3.buckets.reports,
					soundboardReportEvidenceKey(row.report_id!, row.hash),
				),
			).not.toBeNull();
	} finally {
		await harness.shutdown();
	}
});
