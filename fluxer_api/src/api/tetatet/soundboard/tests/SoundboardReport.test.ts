// SPDX-License-Identifier: AGPL-3.0-or-later
import {createReportID, createUserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {SYSTEM_USER_ID} from '@app/api/constants/Core';
import {getSnowflakeService} from '@app/api/middleware/ServiceRegistry';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {ReportRepository} from '@app/api/report/ReportRepository';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {runSweepSoundboardObjects} from '@app/api/worker/tasks/tetatet/SweepSoundboardObjects';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SoundboardReportTarget} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {afterEach, expect, it, vi} from 'vitest';
import {objectLockKey, soundboardReportEvidenceKey} from '../SoundboardKeys';
import {SoundboardReportRepository} from '../SoundboardReportRepository';
import {reportSound, soundReportNoteBody, writeSoundReportNote} from '../SoundboardReportService';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {setupGuildCall} from '../testing/SoundboardCallGateway';
import {uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {readStoredReport, reportSoundBody} from '../testing/SoundboardReportFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => resetSoundboardTestServices());
it('files a heard sound report, copies evidence, and removes the pin', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const listener = b.members[1];
		await services.kv.writeReceipts([listener.userId], b.sound.id);
		const path = `/tetatet/soundboard/sounds/${b.sound.id}`;
		const target = await harness.requestJson({path: `${path}/report-target`, headers: {authorization: listener.token}});
		expect(target.status).toBe(200);
		const targetBody = await target.json();
		expect(SoundboardReportTarget.safeParse(targetBody).success).toBe(true);
		expect(targetBody).toMatchObject({
			sound: {id: b.sound.id, deleted: false},
			reported_user: {id: b.sender.userId},
		});
		const response = await harness.requestJson({
			path: `${path}/report`,
			method: 'POST',
			headers: {authorization: listener.token},
			body: reportSoundBody(),
		});
		expect(response.status).toBe(201);
		const {report_id} = (await response.json()) as {report_id: string};
		expect(await readStoredReport(report_id)).toMatchObject({reportedUserId: BigInt(b.sender.userId)});
		const rows = (await new SoundboardReportRepository().listReportRowsPage(null)).rows;
		const row = rows.find((r) => r.report_id === BigInt(report_id))!;
		expect(row).toMatchObject({evidence_state: 'copied', note_written: true, source_guild_id: null});
		const key = soundboardReportEvidenceKey(BigInt(report_id), row.hash);
		expect(await harness.storageService.getObjectMetadata(Config.s3.buckets.reports, key)).not.toBeNull();
		const notes = await new ReportRepository().listNotes(createReportID(BigInt(report_id)));
		expect(notes).toHaveLength(1);
		expect(notes[0]).toMatchObject({note_id: row.pin_id, author_id: SYSTEM_USER_ID});
		expect(notes[0].body).toContain(`sound_id: ${b.sound.id}`);
		expect(notes[0].body).toContain(key);
		expect((await new SoundboardRepository().listObjectRefs(row.hash)).map((ref) => ref.sound_id)).toEqual([
			BigInt(b.sound.id),
		]);
	} finally {
		await harness.shutdown();
	}
});
it('escapes every line separator in a note name', () => {
	const name = 'x\nsource_guild_id: 1\u0085\u2028\u2029';
	const body = soundReportNoteBody({
		pin_id: 1n,
		report_id: 2n,
		sound_id: 3n,
		sound_name: name,
		sound_state_at_report: 'live',
		owner_kind: 'user',
		owner_id: 4n,
		source_guild_id: null,
		hash: 'ab',
		reporter_id: 5n,
		reported_user_id: 4n,
		pin_until: new Date(),
		evidence_state: 'pending',
		note_written: false,
		created_at: new Date(),
		updated_at: new Date(),
	});
	expect(body.split('\n')).toHaveLength(8);
	expect(/[\u0085\u2028\u2029]/.test(body)).toBe(false);
	expect(JSON.parse(body.split('\n')[2].slice('sound_name: '.length))).toBe(name);
});

it('enforces receipts and retains a pin when evidence copy fails', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const path = `/tetatet/soundboard/sounds/${b.sound.id}`;
		const request = (token: string, suffix: string, method = 'GET') =>
			harness.requestJson({
				path: `${path}/${suffix}`,
				method,
				headers: {authorization: token},
				...(method === 'POST' ? {body: reportSoundBody()} : {}),
			});
		expect((await request(b.outsider.token, 'report-target')).status).toBe(403);
		expect((await request(b.outsider.token, 'report', 'POST')).status).toBe(403);
		await services.kv.writeReceipts([b.sender.userId, b.members[1].userId], b.sound.id);
		expect((await request(b.sender.token, 'report', 'POST')).status).toBe(400);
		harness.storageService.configure({shouldFailCopy: true});
		const response = await request(b.members[1].token, 'report', 'POST');
		expect(response.status).toBe(201);
		const {report_id} = (await response.json()) as {report_id: string};
		const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows.find(
			(r) => r.report_id === BigInt(report_id),
		)!;
		expect(row).toMatchObject({evidence_state: 'pending', note_written: true});
		expect(
			(await new SoundboardRepository().listObjectRefs(row.hash)).find((r) => r.sound_id === row.pin_id),
		).toMatchObject({retain_until: row.pin_until, pending_since: null});
	} finally {
		await harness.shutdown();
	}
});

it('cleans up a dropped report and preserves both rows if pin cleanup fails', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const listener = b.members[1];
		await services.kv.writeReceipts([listener.userId], b.sound.id);
		const user = (await getUserRepository().findUnique(createUserID(BigInt(listener.userId))))!;
		const input = {user, ipKey: null, soundId: BigInt(b.sound.id), answers: reportSoundBody()};
		const dropped = {report_id: '123456789', status: 'pending' as const, reported_at: new Date().toISOString()};
		expect(await reportSound({...input, submit: async () => dropped})).toEqual(dropped);
		expect((await new SoundboardReportRepository().listReportRowsPage(null)).rows).toHaveLength(0);
		const failure = new Error('submit failed');
		await expect(
			reportSound({
				...input,
				submit: async () => {
					throw failure;
				},
			}),
		).rejects.toBe(failure);
		expect((await new SoundboardReportRepository().listReportRowsPage(null)).rows).toHaveLength(0);
		expect(
			await new SoundboardRepository().listObjectRefs(
				(await new SoundboardRepository().getSound(BigInt(b.sound.id)))!.hash,
			),
		).toHaveLength(1);
		const deletePin = vi
			.spyOn(SoundboardRepository.prototype, 'deleteObjectRef')
			.mockRejectedValue(new Error('delete failed'));
		try {
			await expect(
				reportSound({
					...input,
					submit: async () => {
						throw failure;
					},
				}),
			).rejects.toBe(failure);
			const rows = (await new SoundboardReportRepository().listReportRowsPage(null)).rows;
			expect(rows).toHaveLength(1);
			expect(
				(await new SoundboardRepository().listObjectRefs(rows[0].hash)).some((r) => r.sound_id === rows[0].pin_id),
			).toBe(true);
		} finally {
			deletePin.mockRestore();
		}
	} finally {
		await harness.shutdown();
	}
});

it.each(['stored check', 'link', 'note', 'state'] as const)(
	'keeps a stored report successful when %s fails',
	async (failure) => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const services = await installSoundboardTestServices(harness);
			const b = await setupGuildCall(harness);
			await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
			const errorLog = vi.spyOn(sharedTestLogger, 'error');
			const spies = [];
			if (failure === 'stored check')
				spies.push(vi.spyOn(ReportRepository.prototype, 'getReport').mockRejectedValue(new Error('failed')));
			if (failure === 'link')
				spies.push(vi.spyOn(SoundboardReportRepository.prototype, 'linkReport').mockRejectedValue(new Error('failed')));
			if (failure === 'note')
				spies.push(vi.spyOn(ReportRepository.prototype, 'addNote').mockRejectedValue(new Error('failed')));
			if (failure === 'state')
				spies.push(
					vi.spyOn(SoundboardReportRepository.prototype, 'setEvidenceState').mockRejectedValue(new Error('failed')),
				);
			try {
				const response = await harness.requestJson({
					path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
					method: 'POST',
					headers: {authorization: b.members[1].token},
					body: reportSoundBody(),
				});
				expect(response.status).toBe(201);
				const {report_id} = (await response.json()) as {report_id: string};
				const rows = (await new SoundboardReportRepository().listReportRowsPage(null)).rows;
				const row = rows.find((r) => r.sound_id === BigInt(b.sound.id))!;
				if (failure === 'stored check' || failure === 'link' || failure === 'note') {
					expect(errorLog).toHaveBeenCalledTimes(1);
					expect(errorLog).toHaveBeenCalledWith(
						expect.objectContaining({
							report_id,
							pin_id: String(row.pin_id),
							...(failure === 'stored check' ? {reason: 'stored_check_failed'} : {}),
						}),
						expect.any(String),
					);
				}
				if (failure === 'stored check' || failure === 'link') {
					expect(row.report_id).toBeNull();
					expect(row.evidence_state).toBe('pending');
				} else {
					expect(row.report_id).toBe(BigInt(report_id));
					expect(row.note_written).toBe(failure !== 'note');
					expect(row.evidence_state).toBe(failure === 'state' ? 'pending' : 'copied');
				}
				if (failure === 'note') {
					spies[0].mockRestore();
					const linked = {...row, report_id: BigInt(report_id)};
					await writeSoundReportNote(linked, new Date());
					await writeSoundReportNote(linked, new Date());
					expect(await new ReportRepository().listNotes(createReportID(BigInt(report_id)))).toHaveLength(1);
				}
				if (failure !== 'note')
					expect(
						(await new SoundboardRepository().listObjectRefs(row.hash)).some((r) => r.sound_id === row.pin_id),
					).toBe(true);
			} finally {
				for (const spy of spies) spy.mockRestore();
				errorLog.mockRestore();
			}
		} finally {
			await harness.shutdown();
		}
	},
);

it('caps a deleted sound pin at its retention deadline and rejects a missing source', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const listener = b.members[1];
		await services.kv.writeReceipts([listener.userId, b.members[2].userId], b.sound.id);
		const deleted = await harness.requestJson({
			path: `/tetatet/soundboard/@me/sounds/${b.sound.id}`,
			method: 'DELETE',
			headers: {authorization: b.sender.token},
		});
		expect(deleted.status).toBe(204);
		const sound = (await new SoundboardRepository().getSound(BigInt(b.sound.id)))!;
		services.setNow(sound.retain_until!.getTime() - 86400000);
		harness.storageService.configure({shouldFailCopy: true});
		const report = (token: string) =>
			harness.requestJson({
				path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
				method: 'POST',
				headers: {authorization: token},
				body: reportSoundBody(),
			});
		expect((await report(listener.token)).status).toBe(201);
		const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows.find(
			(r) => r.sound_id === sound.sound_id,
		)!;
		expect(row.pin_until).toEqual(sound.retain_until);
		expect(row.sound_state_at_report).toBe('deleted');
		await harness.storageService.deleteObject(Config.s3.buckets.cdn, `soundboard/objects/${sound.hash}.wav`);
		expect((await report(b.members[2].token)).status).toBe(404);
		expect(
			(await new SoundboardReportRepository().listReportRowsPage(null)).rows.filter(
				(r) => r.sound_id === sound.sound_id,
			),
		).toHaveLength(1);
	} finally {
		await harness.shutdown();
	}
});

it('allows a playable guild sound without a receipt and skips a colliding pin ID', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const uploaded = await uploadGuildSound(harness, b.owner.token, b.guild.id);
		expect(uploaded.status).toBe(201);
		const {id} = (await uploaded.json()) as {id: string};
		const sound = (await new SoundboardRepository().getSound(BigInt(id)))!;
		const collision = 111111111111n;
		const next = 111111111112n;
		await new SoundboardRepository().upsertObjectRef({
			hash: sound.hash,
			sound_id: collision,
			retain_until: null,
			pending_since: null,
		});
		const generator = vi
			.spyOn(getSnowflakeService(), 'generate')
			.mockResolvedValueOnce(collision)
			.mockResolvedValueOnce(next);
		harness.storageService.configure({shouldFailCopy: true});
		try {
			const path = `/tetatet/soundboard/sounds/${id}`;
			const token = b.members[1].token;
			expect((await harness.requestJson({path: `${path}/report-target`, headers: {authorization: token}})).status).toBe(
				403,
			);
			expect(
				(
					await harness.requestJson({
						path: `${path}/report-target?channel_id=${b.channel.id}`,
						headers: {authorization: token},
					})
				).status,
			).toBe(200);
			const response = await harness.requestJson({
				path: `${path}/report`,
				method: 'POST',
				headers: {authorization: token},
				body: reportSoundBody({channel_id: b.channel.id}),
			});
			expect(response.status).toBe(201);
			const {report_id} = (await response.json()) as {report_id: string};
			expect(await readStoredReport(report_id)).toMatchObject({reportedGuildId: BigInt(b.guild.id)});
			const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows.find(
				(r) => r.report_id === BigInt(report_id),
			)!;
			expect(row).toMatchObject({pin_id: next, source_guild_id: BigInt(b.guild.id)});
			const refs = await new SoundboardRepository().listObjectRefs(sound.hash);
			expect(refs.find((r) => r.sound_id === collision)?.retain_until).toBeNull();
			expect(refs.some((r) => r.sound_id === next)).toBe(true);
		} finally {
			generator.mockRestore();
		}
	} finally {
		await harness.shutdown();
	}
});

it.each(['insert', 'pin', 'pin and cleanup'] as const)(
	'keeps pin cleanup recoverable when %s fails',
	async (failure) => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const services = await installSoundboardTestServices(harness);
			const b = await setupGuildCall(harness);
			await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
			const original = SoundboardRepository.prototype.upsertObjectRef;
			const errorLog = vi.spyOn(sharedTestLogger, 'error');
			const spies = [];
			if (failure === 'insert')
				spies.push(
					vi.spyOn(SoundboardReportRepository.prototype, 'insertReportRow').mockRejectedValue(new Error('failed')),
				);
			else
				spies.push(
					vi.spyOn(SoundboardRepository.prototype, 'upsertObjectRef').mockImplementation(async function (
						this: SoundboardRepository,
						ref,
					) {
						await original.call(this, ref);
						throw new Error('failed');
					}),
				);
			if (failure === 'pin and cleanup')
				spies.push(vi.spyOn(SoundboardRepository.prototype, 'deleteObjectRef').mockRejectedValue(new Error('failed')));
			try {
				const response = await harness.requestJson({
					path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
					method: 'POST',
					headers: {authorization: b.members[1].token},
					body: reportSoundBody(),
				});
				expect(response.status).toBe(503);
				const rows = (await new SoundboardReportRepository().listReportRowsPage(null)).rows;
				expect(rows).toHaveLength(failure === 'pin and cleanup' ? 1 : 0);
				if (rows.length)
					expect(
						(await new SoundboardRepository().listObjectRefs(rows[0].hash)).some(
							(ref) => ref.sound_id === rows[0].pin_id,
						),
					).toBe(true);
			} finally {
				for (const spy of spies) spy.mockRestore();
				errorLog.mockRestore();
			}
		} finally {
			await harness.shutdown();
		}
	},
);

it('returns unavailable on receipt read failure on both routes', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const spy = vi
			.spyOn(services.kv, 'hasReceipt')
			.mockRejectedValue(new (await import('../SoundboardErrors')).SoundboardError('SOUNDBOARD_UNAVAILABLE', 503));
		try {
			const path = `/tetatet/soundboard/sounds/${b.sound.id}`;
			expect(
				(await harness.requestJson({path: `${path}/report-target`, headers: {authorization: b.members[1].token}}))
					.status,
			).toBe(503);
			expect(
				(
					await harness.requestJson({
						path: `${path}/report`,
						method: 'POST',
						headers: {authorization: b.members[1].token},
						body: reportSoundBody(),
					})
				).status,
			).toBe(503);
		} finally {
			spy.mockRestore();
		}
	} finally {
		await harness.shutdown();
	}
});

it('refuses unauthorized and self reports before writing a side row or pin', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const repo = new SoundboardRepository();
		const sound = (await repo.getSound(BigInt(b.sound.id)))!;
		const initialReports = await new ReportRepository().listAllReportsPaginated(100);
		const insert = vi.spyOn(SoundboardReportRepository.prototype, 'insertReportRow');
		const pin = vi.spyOn(SoundboardRepository.prototype, 'upsertObjectRef');
		const post = (id: string, token: string, channel_id?: string) =>
			harness.requestJson({
				path: `/tetatet/soundboard/sounds/${id}/report`,
				method: 'POST',
				headers: {authorization: token},
				body: reportSoundBody({channel_id}),
			});
		try {
			expect((await post(b.sound.id, b.outsider.token)).status).toBe(403);
			expect((await post(b.sound.id, b.outsider.token, b.channel.id)).status).toBe(403);
			expect((await post('123456789123456789', b.outsider.token)).status).toBe(403);
			await services.kv.writeReceipts([b.members[1].userId], '123456789123456789');
			expect((await post('123456789123456789', b.members[1].token)).status).toBe(404);
			await services.kv.writeReceipts([b.sender.userId], b.sound.id);
			expect((await post(b.sound.id, b.sender.token)).status).toBe(400);
			expect(
				(
					await harness.requestJson({
						path: `/tetatet/soundboard/sounds/${b.sound.id}/report-target`,
						headers: {authorization: b.sender.token},
					})
				).status,
			).toBe(400);
			expect(await new ReportRepository().listAllReportsPaginated(100)).toHaveLength(initialReports.length);
			expect(insert).not.toHaveBeenCalled();
			expect(pin).not.toHaveBeenCalled();
			expect((await repo.listObjectRefs(sound.hash)).map((ref) => ref.sound_id)).toEqual([sound.sound_id]);
		} finally {
			insert.mockRestore();
			pin.mockRestore();
		}
	} finally {
		await harness.shutdown();
	}
});

it('rejects a deleting sound without creating a report or pin', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const repo = new SoundboardRepository();
		const sound = (await repo.getSound(BigInt(b.sound.id)))!;
		await repo.updateSound({...sound, state: 'deleting'});
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
			method: 'POST',
			headers: {authorization: b.members[1].token},
			body: reportSoundBody(),
		});
		expect(response.status).toBe(503);
		expect((await new SoundboardReportRepository().listReportRowsPage(null)).rows).toHaveLength(0);
		expect((await repo.listObjectRefs(sound.hash)).map((ref) => ref.sound_id)).toEqual([sound.sound_id]);
	} finally {
		await harness.shutdown();
	}
});

it('uses receipt authorization even after the channel permission is lost', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const uploaded = await uploadGuildSound(harness, b.owner.token, b.guild.id);
		const {id} = (await uploaded.json()) as {id: string};
		const listener = b.members[1];
		await b.deny(listener.userId, Permissions.USE_SOUNDBOARD);
		const post = () =>
			harness.requestJson({
				path: `/tetatet/soundboard/sounds/${id}/report`,
				method: 'POST',
				headers: {authorization: listener.token},
				body: reportSoundBody({channel_id: b.channel.id}),
			});
		expect((await post()).status).toBe(403);
		await services.kv.writeReceipts([listener.userId], id);
		expect((await post()).status).toBe(201);
	} finally {
		await harness.shutdown();
	}
});

it('waits for the object lock and checks for a concurrent upload collision', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		const repo = new SoundboardRepository();
		const sound = (await repo.getSound(BigInt(b.sound.id)))!;
		const first = 111111111111n,
			second = 111111111112n;
		const generate = vi
			.spyOn(getSnowflakeService(), 'generate')
			.mockResolvedValueOnce(first)
			.mockResolvedValueOnce(second);
		const acquire = vi.spyOn(services.kv, 'withLock');
		let release!: () => void;
		let ready!: () => void;
		const held = new Promise<void>((resolve) => {
			ready = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const holder = services.kv.withLock(objectLockKey(sound.hash), 30, async () => {
			ready();
			await gate;
		});
		await held;
		harness.storageService.configure({shouldFailCopy: true});
		try {
			const response = harness.requestJson({
				path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
				method: 'POST',
				headers: {authorization: b.members[1].token},
				body: reportSoundBody(),
			});
			await vi.waitFor(() => expect(acquire.mock.calls.length).toBeGreaterThan(1));
			await repo.upsertObjectRef({hash: sound.hash, sound_id: first, retain_until: null, pending_since: null});
			release();
			await holder;
			expect((await response).status).toBe(201);
			const rows = (await new SoundboardReportRepository().listReportRowsPage(null)).rows;
			expect(rows.map((row) => row.pin_id)).toEqual([second]);
			expect((await repo.listObjectRefs(sound.hash)).find((ref) => ref.sound_id === first)?.retain_until).toBeNull();
		} finally {
			release();
			await holder;
			generate.mockRestore();
			acquire.mockRestore();
		}
	} finally {
		await harness.shutdown();
	}
});

it('returns unavailable after exhausting the object lock retries', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		const repo = new SoundboardRepository();
		const sound = (await repo.getSound(BigInt(b.sound.id)))!;
		let release!: () => void;
		let ready!: () => void;
		const held = new Promise<void>((resolve) => {
			ready = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const holder = services.kv.withLock(objectLockKey(sound.hash), 30, async () => {
			ready();
			await gate;
		});
		await held;
		try {
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
				method: 'POST',
				headers: {authorization: b.members[1].token},
				body: reportSoundBody(),
			});
			expect(response.status).toBe(503);
			expect((await new SoundboardReportRepository().listReportRowsPage(null)).rows).toHaveLength(0);
			expect((await repo.listObjectRefs(sound.hash)).map((ref) => ref.sound_id)).toEqual([sound.sound_id]);
		} finally {
			release();
			await holder;
		}
	} finally {
		await harness.shutdown();
	}
});

it('gives two reporters distinct pending pins on the same sound', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		await services.kv.writeReceipts([b.members[1].userId, b.members[2].userId], b.sound.id);
		harness.storageService.configure({shouldFailCopy: true});
		for (const member of [b.members[1], b.members[2]]) {
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
				method: 'POST',
				headers: {authorization: member.token},
				body: reportSoundBody(),
			});
			expect(response.status).toBe(201);
		}
		const rows = (await new SoundboardReportRepository().listReportRowsPage(null)).rows;
		expect(rows).toHaveLength(2);
		expect(new Set(rows.map((row) => row.pin_id)).size).toBe(2);
		const refs = await new SoundboardRepository().listObjectRefs(rows[0].hash);
		for (const row of rows) expect(refs.some((ref) => ref.sound_id === row.pin_id)).toBe(true);
	} finally {
		await harness.shutdown();
	}
});

it('caps the pin and the sweep purges the source at the sound retention deadline', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const b = await setupGuildCall(harness);
		const day = 86400000;
		const start = Date.now();
		services.setNow(start);
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/@me/sounds/${b.sound.id}`,
					method: 'DELETE',
					headers: {authorization: b.sender.token},
				})
			).status,
		).toBe(204);
		const sound = (await new SoundboardRepository().getSound(BigInt(b.sound.id)))!;
		services.setNow(start + 29 * day);
		harness.storageService.configure({shouldFailCopy: true});
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
					method: 'POST',
					headers: {authorization: b.members[1].token},
					body: reportSoundBody(),
				})
			).status,
		).toBe(201);
		const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows[0];
		expect(row.pin_until).toEqual(sound.retain_until);
		services.setNow(sound.retain_until!.getTime() + 1);
		await runSweepSoundboardObjects(new Date(sound.retain_until!.getTime() + 1));
		expect(
			await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, `soundboard/objects/${sound.hash}.wav`),
		).toBeNull();
	} finally {
		clearWorkerDependencies();
		await harness.shutdown();
	}
});

it('rejects both report routes when the flag is off', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		await services.resetFlag();
		for (const [method, suffix] of [
			['GET', 'report-target'],
			['POST', 'report'],
		] as const) {
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/sounds/${b.sound.id}/${suffix}`,
				method,
				headers: {authorization: b.members[1].token},
				...(method === 'POST' ? {body: reportSoundBody()} : {}),
			});
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
		}
	} finally {
		await harness.shutdown();
	}
});

it('applies channel, block, membership, and favorite rules to reports', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const {createChannel, createChannelInvite, acceptInvite} = await import('@app/api/guild/tests/GuildTestUtils');
		const {setupSoundboardGuild} = await import('../testing/SoundboardGuildFixtures');
		const b = await setupGuildCall(harness);
		const a = await setupSoundboardGuild(harness);
		const sound = (await (await uploadGuildSound(harness, a.owner.token, a.guild.id)).json()) as {id: string};
		const invite = await createChannelInvite(harness, a.owner.token, a.guild.system_channel_id!);
		await acceptInvite(harness, b.sender.token, invite.code);
		const voice = await createChannel(harness, a.owner.token, a.guild.id, 'voice', 2);
		const text = await createChannel(harness, a.owner.token, a.guild.id, 'text', 0);
		const request = (path: string, method: string, token: string, body?: object) =>
			harness.requestJson({path, method, headers: {authorization: token}, ...(body ? {body} : {})});
		const report = (token: string, channel?: string) =>
			request(`/tetatet/soundboard/sounds/${sound.id}/report`, 'POST', token, reportSoundBody({channel_id: channel}));
		for (const channel of [undefined, text.id, b.channel.id]) {
			const response = await report(b.sender.token, channel);
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_REPORT_NOT_ALLOWED'});
		}
		expect((await request(`/tetatet/soundboard/@me/favorites/${sound.id}`, 'PUT', b.sender.token)).status).toBe(200);
		const policy = `/tetatet/soundboard/guilds/${b.guild.id}/policy`;
		expect((await request(policy, 'PATCH', b.owner.token, {allow_external: false})).status).toBe(200);
		expect((await report(b.sender.token, b.channel.id)).status).toBe(403);
		expect((await request(policy, 'PATCH', b.owner.token, {allow_external: true})).status).toBe(200);
		const block = `/tetatet/soundboard/guilds/${b.guild.id}/blocks/${sound.id}`;
		expect((await request(block, 'PUT', b.owner.token)).status).toBe(204);
		expect((await report(b.sender.token, b.channel.id)).status).toBe(403);
		expect((await request(block, 'DELETE', b.owner.token)).status).toBe(204);
		const success = await report(b.sender.token, b.channel.id);
		expect(success.status).toBe(201);
		const id = ((await success.json()) as {report_id: string}).report_id;
		expect(await readStoredReport(id)).toMatchObject({reportedGuildId: BigInt(a.guild.id)});
		await services.kv.writeReceipts([b.outsider.userId], sound.id);
		const outsider = await report(b.outsider.token);
		expect(outsider.status).toBe(201);
		expect(await readStoredReport(((await outsider.json()) as {report_id: string}).report_id)).toMatchObject({
			reportedGuildId: null,
		});
		const deleted = (await new SoundboardRepository().getSound(BigInt(sound.id)))!;
		await new SoundboardRepository().updateSound({
			...deleted,
			state: 'deleted',
			retain_until: new Date(Date.now() + 86400000),
		});
		expect((await report(a.plain.token, voice.id)).status).toBe(403);
	} finally {
		await harness.shutdown();
	}
});

it('rejects a second report on the same uploader without retaining its pin', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const second = await harness.requestJson({
			path: '/tetatet/soundboard/@me/sounds',
			method: 'POST',
			headers: {authorization: b.sender.token},
			body: {
				name: 'second',
				audio: Buffer.from(
					(await import('../testing/SoundboardWavFixtures')).makeTestWav({
						sampleRate: 48000,
						durationMs: 200,
						amplitude: 0.2,
					}),
				).toString('base64'),
			},
		});
		expect(second.status).toBe(201);
		const id = ((await second.json()) as {id: string}).id;
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		await services.kv.writeReceipts([b.members[1].userId], id);
		const post = (soundId: string) =>
			harness.requestJson({
				path: `/tetatet/soundboard/sounds/${soundId}/report`,
				method: 'POST',
				headers: {authorization: b.members[1].token},
				body: reportSoundBody(),
			});
		expect((await post(b.sound.id)).status).toBe(201);
		const response = await post(id);
		expect(response.status).toBe(409);
		const repo = new SoundboardRepository();
		const sound = (await repo.getSound(BigInt(id)))!;
		expect(
			(await new SoundboardReportRepository().listReportRowsPage(null)).rows.filter(
				(r) => r.sound_id === sound.sound_id,
			),
		).toHaveLength(0);
		expect((await repo.listObjectRefs(sound.hash)).map((r) => r.sound_id)).toEqual([sound.sound_id]);
	} finally {
		await harness.shutdown();
	}
});

it('keeps the source through the pin if the sound reference disappears', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const b = await setupGuildCall(harness);
		const now = Date.now();
		services.setNow(now);
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		harness.storageService.configure({shouldFailCopy: true});
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
			method: 'POST',
			headers: {authorization: b.members[1].token},
			body: reportSoundBody(),
		});
		expect(response.status).toBe(201);
		const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows[0];
		expect(row.pin_until.getTime()).toBe(now + 30 * 86400000);
		const repo = new SoundboardRepository();
		await repo.deleteObjectRef(row.hash, row.sound_id);
		services.setNow(now + 2 * 86400000);
		await runSweepSoundboardObjects(new Date(now + 2 * 86400000));
		expect(
			await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, `soundboard/objects/${row.hash}.wav`),
		).not.toBeNull();
	} finally {
		clearWorkerDependencies();
		await harness.shutdown();
	}
});

it.each(['report lookup', 'destination metadata'] as const)('returns success when copy %s fails', async (failure) => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		const warn = vi.spyOn(sharedTestLogger, 'warn');
		const getReport = vi.spyOn(ReportRepository.prototype, 'getReport');
		const originalMetadata = harness.storageService.getObjectMetadata.bind(harness.storageService);
		const metadata = vi.spyOn(harness.storageService, 'getObjectMetadata');
		if (failure === 'report lookup')
			getReport
				.mockImplementationOnce(getReport.getMockImplementation()!)
				.mockRejectedValueOnce(new Error('copy lookup failed'));
		else {
			metadata.mockImplementation(async (bucket, key) => {
				if (bucket === Config.s3.buckets.reports) throw new Error('metadata failed');
				return originalMetadata(bucket, key);
			});
		}
		try {
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
				method: 'POST',
				headers: {authorization: b.members[1].token},
				body: reportSoundBody(),
			});
			expect(response.status).toBe(201);
			const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows[0];
			expect(row).toMatchObject({
				report_id: BigInt(((await response.json()) as {report_id: string}).report_id),
				note_written: true,
				evidence_state: 'pending',
			});
			expect(
				(await new SoundboardRepository().listObjectRefs(row.hash)).some((ref) => ref.sound_id === row.pin_id),
			).toBe(true);
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			getReport.mockRestore();
			metadata.mockRestore();
			warn.mockRestore();
		}
	} finally {
		await harness.shutdown();
	}
});

it('shares the mutate IP limit across accounts and report requests', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	const previous = Config.dev.disableRateLimits;
	try {
		await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		Config.dev.disableRateLimits = false;
		for (let i = 0; i < 60; i++) {
			const response = await harness.requestJson({
				path: '/tetatet/soundboard/@me/settings',
				method: 'PATCH',
				headers: {authorization: [b.sender, b.members[1], b.members[2]][i % 3].token},
				body: {volume: 100},
			});
			expect(response.status).toBe(200);
		}
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
			method: 'POST',
			headers: {authorization: b.members[1].token},
			body: reportSoundBody(),
		});
		expect(response.status).toBe(429);
	} finally {
		Config.dev.disableRateLimits = previous;
		await harness.shutdown();
	}
}, 30000);

it('keeps a renamed sound on one escaped note line', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const b = await setupGuildCall(harness);
		const name = 'x\nsource_guild_id: 1\nhash: 00';
		const renamed = await harness.requestJson({
			path: `/tetatet/soundboard/@me/sounds/${b.sound.id}`,
			method: 'PATCH',
			headers: {authorization: b.sender.token},
			body: {name},
		});
		expect(renamed.status).toBe(200);
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
			method: 'POST',
			headers: {authorization: b.members[1].token},
			body: reportSoundBody(),
		});
		expect(response.status).toBe(201);
		const id = ((await response.json()) as {report_id: string}).report_id;
		const notes = await new ReportRepository().listNotes(createReportID(BigInt(id)));
		const lines = notes[0].body.split('\n');
		expect(lines).toHaveLength(8);
		expect(JSON.parse(lines[2].slice('sound_name: '.length))).toBe(name);
		expect(lines.filter((line) => line.startsWith('source_guild_id:'))).toHaveLength(1);
		expect(lines.filter((line) => line.startsWith('hash:'))).toHaveLength(1);
	} finally {
		await harness.shutdown();
	}
});

it('purges the source after both its retention and report pin expire', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const b = await setupGuildCall(harness);
		const start = Date.now();
		services.setNow(start);
		await services.kv.writeReceipts([b.members[1].userId], b.sound.id);
		harness.storageService.configure({shouldFailCopy: true});
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/sounds/${b.sound.id}/report`,
					method: 'POST',
					headers: {authorization: b.members[1].token},
					body: reportSoundBody(),
				})
			).status,
		).toBe(201);
		const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows[0];
		services.setNow(start + 10 * 86400000);
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/@me/sounds/${b.sound.id}`,
					method: 'DELETE',
					headers: {authorization: b.sender.token},
				})
			).status,
		).toBe(204);
		services.setNow(start + 41 * 86400000);
		await runSweepSoundboardObjects(new Date(start + 41 * 86400000));
		expect(await new SoundboardRepository().getSound(BigInt(b.sound.id))).toBeNull();
		expect(
			await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, `soundboard/objects/${row.hash}.wav`),
		).toBeNull();
	} finally {
		clearWorkerDependencies();
		await harness.shutdown();
	}
});

it('files a report after a group call play issues receipts', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const services = await installSoundboardTestServices(harness);
		const {createTestAccount} = await import('@app/api/auth/tests/AuthTestUtils');
		const {createFriendship, createGroupDmChannel} = await import('@app/api/channel/tests/ChannelTestUtils');
		const {setInjectedGatewayService} = await import('@app/api/middleware/ServiceRegistry');
		const {CallGateway} = await import('../testing/SoundboardCallGateway');
		const {makeTestWav} = await import('../testing/SoundboardWavFixtures');
		const [a, b, c] = await Promise.all(Array.from({length: 3}, () => createTestAccount(harness)));
		await createFriendship(harness, a, b);
		await createFriendship(harness, a, c);
		const dm = await createGroupDmChannel(harness, a.token, [b.userId, c.userId]);
		const gateway = new CallGateway();
		gateway.roster = [a, b, c].map((account, i) => ({
			userId: account.userId,
			connectionId: `call-${i}`,
			channelId: dm.id,
		}));
		setInjectedGatewayService(gateway);
		const upload = await harness.requestJson({
			path: '/tetatet/soundboard/@me/sounds',
			method: 'POST',
			headers: {authorization: a.token},
			body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
		});
		expect(upload.status).toBe(201);
		const sound = (await upload.json()) as {id: string};
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/channels/${dm.id}/plays`,
					method: 'POST',
					headers: {authorization: a.token},
					body: {sound_id: sound.id, connection_id: 'call-0', play_id: 'report-test-play-001'},
				})
			).status,
		).toBe(200);
		expect(await services.kv.hasReceipt(b.userId, sound.id)).toBe(true);
		expect(await services.kv.hasReceipt(c.userId, sound.id)).toBe(true);
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/sounds/${sound.id}/report`,
			method: 'POST',
			headers: {authorization: b.token},
			body: reportSoundBody(),
		});
		expect(response.status).toBe(201);
		const id = ((await response.json()) as {report_id: string}).report_id;
		const report = await readStoredReport(id);
		expect(report).toMatchObject({
			reportedUserId: BigInt(a.userId),
			reportedGuildId: null,
			flowSteps: reportSoundBody().steps,
		});
		const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows.find(
			(r) => r.report_id === BigInt(id),
		)!;
		expect(row).toMatchObject({evidence_state: 'copied', note_written: true, source_guild_id: null});
		const source = await harness.storageService.readObject(Config.s3.buckets.cdn, `soundboard/objects/${row.hash}.wav`);
		const copy = await harness.storageService.readObject(
			Config.s3.buckets.reports,
			soundboardReportEvidenceKey(BigInt(id), row.hash),
		);
		expect(copy).toEqual(source);
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/@me/sounds/${sound.id}`,
					method: 'DELETE',
					headers: {authorization: a.token},
				})
			).status,
		).toBe(204);
		const deleted = (await new SoundboardRepository().getSound(BigInt(sound.id)))!;
		services.setNow(deleted.retain_until!.getTime() - 86400000);
		const deletedReport = await harness.requestJson({
			path: `/tetatet/soundboard/sounds/${sound.id}/report`,
			method: 'POST',
			headers: {authorization: c.token},
			body: reportSoundBody(),
		});
		expect(deletedReport.status).toBe(201);
		const deletedId = ((await deletedReport.json()) as {report_id: string}).report_id;
		const deletedRow = (await new SoundboardReportRepository().listReportRowsPage(null)).rows.find(
			(r) => r.report_id === BigInt(deletedId),
		)!;
		expect(deletedRow).toMatchObject({
			evidence_state: 'copied',
			sound_state_at_report: 'deleted',
			pin_until: deleted.retain_until,
		});
		expect((await new ReportRepository().listNotes(createReportID(BigInt(deletedId))))[0].body).toContain(
			'sound_state_at_report: deleted',
		);
	} finally {
		await harness.shutdown();
	}
});
