// SPDX-License-Identifier: AGPL-3.0-or-later
import {getGuildAuditLogService} from '@app/api/middleware/ServiceSingletons';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {blockLockKey} from '../SoundboardKeys';
import {SoundboardReferenceRepository} from '../SoundboardReferenceRepository';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {listAuditEntries, setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

describe('community sound blocks', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		resetSoundboardTestServices();
	});
	it('enforces access, validates sounds and records idempotent block and unblock audits', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const a = await setupSoundboardGuild(harness);
			const b = await setupSoundboardGuild(harness);
			const uploaded = await uploadGuildSound(harness, a.owner.token, a.guild.id, {name: 'external'});
			const x = (await uploaded.json()) as {id: string};
			const own = (await (await uploadGuildSound(harness, b.owner.token, b.guild.id)).json()) as {id: string};
			const personal = (await (
				await harness.requestJson({
					path: '/tetatet/soundboard/@me/sounds',
					method: 'POST',
					headers: {authorization: a.owner.token},
					body: {
						name: 'personal',
						audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64'),
					},
				})
			).json()) as {id: string};
			const root = `/tetatet/soundboard/guilds/${b.guild.id}/blocks`;
			const request = (method: 'GET' | 'PUT' | 'DELETE', token: string, id?: string, reason?: string) =>
				harness.requestJson({
					path: id ? `${root}/${id}` : root,
					method,
					headers: {authorization: token, ...(reason ? {'x-audit-log-reason': reason} : {})},
				});
			for (const id of [x.id, '123']) {
				const denied = await request('PUT', b.plain.token, id);
				expect(denied.status).toBe(403);
				expect(await denied.json()).toMatchObject({
					code: 'SOUNDBOARD_MISSING_PERMISSION',
					permission: 'MANAGE_EXPRESSIONS',
				});
			}
			expect((await request('PUT', b.outsider.token, x.id)).status).toBe(404);
			expect((await request('PUT', b.governor.token, x.id)).status).toBe(403);
			expect((await request('GET', b.plain.token)).status).toBe(403);
			expect((await request('PUT', b.manager.token, x.id, 'moderation')).status).toBe(204);
			expect((await request('PUT', b.manager.token, x.id)).status).toBe(204);
			expect((await request('PUT', b.manager.token, own.id)).status).toBe(204);
			expect((await request('PUT', b.admin.token, own.id)).status).toBe(204);
			for (const id of [personal.id, '123']) {
				const response = await request('PUT', b.manager.token, id);
				expect(response.status).toBe(404);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_SOUND'});
			}
			const repo = new SoundboardReferenceRepository();
			expect(await repo.getBlock(BigInt(b.guild.id), BigInt(x.id))).toMatchObject({
				owner_id: BigInt(a.guild.id),
				name: 'external',
			});
			const audit = async (action: number) =>
				(
					(await (await listAuditEntries(harness, b.owner.token, b.guild.id, action)).json()) as {
						audit_log_entries: Array<{
							target_id: string;
							reason?: string;
							changes: Array<{key: string; new_value?: unknown; old_value?: unknown}>;
						}>;
					}
				).audit_log_entries.filter((e) => e.target_id === x.id);
			const created = await audit(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_BLOCK);
			expect(created).toHaveLength(1);
			expect(created[0]).toMatchObject({
				reason: 'moderation',
				changes: expect.arrayContaining([
					{key: 'name', new_value: 'external'},
					{key: 'owner_id', new_value: a.guild.id},
				]),
			});
			expect(
				(
					await harness.requestJson({
						path: `/tetatet/soundboard/guilds/${a.guild.id}/sounds/${x.id}`,
						method: 'DELETE',
						headers: {authorization: a.owner.token},
					})
				).status,
			).toBe(204);
			const deleted = await request('PUT', b.manager.token, x.id);
			expect(deleted.status).toBe(404);
			expect(await deleted.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_SOUND'});
			expect((await request('DELETE', b.manager.token, x.id)).status).toBe(204);
			expect((await request('DELETE', b.manager.token, x.id)).status).toBe(204);
			const removed = await audit(AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UNBLOCK);
			expect(removed).toHaveLength(1);
			expect(removed[0].changes).toEqual(
				expect.arrayContaining([
					{key: 'name', old_value: 'external'},
					{key: 'owner_id', old_value: a.guild.id},
				]),
			);
		} finally {
			await harness.shutdown();
		}
	});
	it('lists recent live external sounds and applies the cap', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const a = await setupSoundboardGuild(harness);
			const b = await setupSoundboardGuild(harness);
			const ids: Array<string> = [];
			for (let i = 0; i < 4; i++)
				ids.push(((await (await uploadGuildSound(harness, a.owner.token, a.guild.id)).json()) as {id: string}).id);
			const root = `/tetatet/soundboard/guilds/${b.guild.id}/blocks`;
			const request = (method: 'GET' | 'PUT', id?: string) =>
				harness.requestJson({path: id ? `${root}/${id}` : root, method, headers: {authorization: b.manager.token}});
			const now = Date.now();
			deps.setNow(now);
			expect((await request('PUT', ids[0])).status).toBe(204);
			deps.setNow(now + 1);
			expect((await request('PUT', ids[1])).status).toBe(204);
			await deps.kv.recordExternalPlay(b.guild.id, ids[3], a.owner.userId, now - 691200001);
			await deps.kv.recordExternalPlay(b.guild.id, ids[0], a.owner.userId, now + 1);
			await deps.kv.recordExternalPlay(b.guild.id, ids[1], '123', now + 2);
			await deps.kv.recordExternalPlay(b.guild.id, ids[2], a.owner.userId, now + 3);
			const soundRepo = new SoundboardRepository();
			const deleted = await soundRepo.getSound(BigInt(ids[2]));
			if (!deleted) throw new Error('missing fixture');
			await soundRepo.updateSound({...deleted, state: 'deleted'});
			const body = (await (await request('GET')).json()) as {
				blocked: Array<{sound_id: string}>;
				recent_external: Array<{sound_id: string; blocked: boolean; last_sender: {id: string} | null}>;
			};
			expect(body.blocked.map((row) => row.sound_id)).toEqual([ids[1], ids[0]]);
			expect(body.recent_external).toMatchObject([
				{sound_id: ids[1], blocked: true, last_sender: null},
				{sound_id: ids[0], blocked: true, last_sender: {id: a.owner.userId}},
			]);
			const repo = new SoundboardReferenceRepository();
			for (let i = 0; i < 998; i++)
				await repo.upsertBlock({
					guild_id: BigInt(b.guild.id),
					sound_id: BigInt(i + 1000),
					owner_id: BigInt(a.guild.id),
					name: 'seed',
					blocked_by: BigInt(b.owner.userId),
					created_at: new Date(now),
				});
			const full = await request('PUT', ids[3]);
			expect(full.status).toBe(400);
			expect(await full.json()).toMatchObject({code: 'MAX_SOUNDBOARD_BLOCKS', max: 1000});
			expect((await request('PUT', ids[0])).status).toBe(204);
		} finally {
			await harness.shutdown();
		}
	});
	it('serializes concurrent writes and their audit entries, and reports a busy lock', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const a = await setupSoundboardGuild(harness);
			const b = await setupSoundboardGuild(harness);
			const ids: Array<string> = [];
			for (let i = 0; i < 5; i++)
				ids.push(((await (await uploadGuildSound(harness, a.owner.token, a.guild.id)).json()) as {id: string}).id);
			const key = blockLockKey(b.guild.id);
			let held = false;
			const lock = deps.kv.withLock.bind(deps.kv);
			vi.spyOn(deps.kv, 'withLock').mockImplementation((k, ttl, fn) =>
				lock(k, ttl, async () => {
					if (k === key) held = true;
					try {
						return await fn();
					} finally {
						if (k === key) held = false;
					}
				}),
			);
			const records: Array<number> = [];
			const audit = getGuildAuditLogService();
			const record = audit.record.bind(audit);
			vi.spyOn(audit, 'record').mockImplementation(async (input) => {
				if (input.action === 234 || input.action === 235) {
					expect(held).toBe(true);
					records.push(input.action);
				}
				return record(input);
			});
			const request = (method: 'PUT' | 'DELETE', id: string) =>
				harness.requestJson({
					path: `/tetatet/soundboard/guilds/${b.guild.id}/blocks/${id}`,
					method,
					headers: {authorization: b.manager.token},
				});
			expect((await Promise.all(ids.map((id) => request('PUT', id)))).map((r) => r.status)).toEqual([
				204, 204, 204, 204, 204,
			]);
			expect(records).toHaveLength(5);
			const repo = new SoundboardReferenceRepository();
			for (let i = 0; i < 20; i++) {
				const results = await Promise.all([request('PUT', ids[0]), request('DELETE', ids[0])]);
				expect(results.map((r) => r.status)).toEqual([204, 204]);
				expect(records.at(-1)).toBe((await repo.getBlock(BigInt(b.guild.id), BigInt(ids[0]))) ? 234 : 235);
			}
			await lock(key, 10, async () => {
				const busy = await request('PUT', ids[0]);
				expect(busy.status).toBe(409);
				expect(await busy.json()).toMatchObject({code: 'SOUNDBOARD_STATE_BUSY'});
			});
			await deps.resetFlag();
			for (const [method, path] of [
				['GET', `/tetatet/soundboard/guilds/${b.guild.id}/blocks`],
				['PUT', `/tetatet/soundboard/guilds/${b.guild.id}/blocks/${ids[0]}`],
				['DELETE', `/tetatet/soundboard/guilds/${b.guild.id}/blocks/${ids[0]}`],
			] as const)
				expect((await harness.requestJson({method, path, headers: {authorization: b.manager.token}})).status).toBe(404);
		} finally {
			await harness.shutdown();
		}
	}, 30000);
});
