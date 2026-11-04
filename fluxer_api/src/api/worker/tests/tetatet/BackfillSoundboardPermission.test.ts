// SPDX-License-Identifier: AGPL-3.0-or-later

import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createChannelID, createGuildID, type GuildID, guildIdToRoleId} from '@app/api/BrandedTypes';
import * as queries from '@app/api/database/CassandraQueryExecution';
import {mapGuildRoleToResponse} from '@app/api/guild/GuildModel';
import {createChannel, createGuild} from '@app/api/guild/tests/GuildTestUtils';
import {getSnowflakeService} from '@app/api/middleware/ServiceRegistry';
import {getChannelRepository, getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {createTestWorkerHelpers} from '@app/api/test/SyncTaskWorkerService';
import task, {
	backfillSoundboardPermission,
	queueSoundboardPermissionBackfill,
} from '@app/api/worker/tasks/tetatet/BackfillSoundboardPermission';
import {getBackfillMarker} from '@app/api/worker/tasks/tetatet/TetatetBackfillTables';
import {clearWorkerDependencies, getWorkerDependencies, setWorkerDependencies} from '@app/api/worker/WorkerContext';
import {initializeWorkerDependencies} from '@app/api/worker/WorkerDependencies';
import {validateLaneCompleteness} from '@app/api/worker/WorkerLaneConfig';
import {workerTasks} from '@app/api/worker/WorkerTaskRegistry';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import type {GuildRoleResponse} from '@fluxer/schema/src/domains/guild/GuildRoleSchemas';
import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

describe('soundboard permission backfill', () => {
	let harness: ApiTestHarness;
	let ids: Array<GuildID>;
	let now: number;
	let ownerToken: string;
	let gateway: Awaited<ReturnType<typeof initializeWorkerDependencies>>['gatewayService'];
	let state: Map<GuildID, GuildRoleResponse>;
	let dropped: Set<GuildID>;
	let dispatch: ReturnType<typeof vi.spyOn>;
	let reload: ReturnType<typeof vi.spyOn>;
	const options = () => ({
		now: () => now,
		sleep: async (ms: number) => {
			now += ms;
		},
		pageSize: 2,
		settleMs: 10,
		confirmDelayMs: 1,
	});
	const marker = (id: GuildID) => getBackfillMarker('soundboard_perm', id);
	beforeAll(async () => {
		harness = await createApiTestHarness();
	});
	beforeEach(async () => {
		vi.restoreAllMocks();
		await harness.reset();
		const deps = await initializeWorkerDependencies(getSnowflakeService());
		gateway = deps.gatewayService;
		setWorkerDependencies(deps);
		const owner = await createTestAccount(harness);
		ownerToken = owner.token;
		ids = [];
		for (let i = 0; i < 3; i++) {
			const guild = await createGuild(harness, owner.token, `Backfill ${i}`);
			const id = createGuildID(BigInt(guild.id));
			ids.push(id);
			const repo = getGuildRepository();
			const role = (await repo.getRole(guildIdToRoleId(id), id))!;
			await repo.upsertRole({...role.toRow(), permissions: role.permissions & ~Permissions.USE_SOUNDBOARD});
		}
		now = 0;
		state = new Map();
		dropped = new Set();
		const load = async (id: GuildID) => {
			const role = await getGuildRepository().getRole(guildIdToRoleId(id), id);
			if (role) state.set(id, mapGuildRoleToResponse(role));
		};
		for (const id of ids) await load(id);
		dispatch = vi.spyOn(gateway, 'dispatchGuild').mockImplementation(async ({guildId, data, event}) => {
			if (event === 'GUILD_ROLE_UPDATE_BULK' && !dropped.has(guildId)) {
				state.set(guildId, (data as {roles: Array<GuildRoleResponse>}).roles[0]!);
			}
		});
		reload = vi.spyOn(gateway, 'reloadGuild').mockImplementation(load);
		const original = gateway.getGuildAuthContext.bind(gateway);
		vi.spyOn(gateway, 'getGuildAuthContext').mockImplementation(async (params) => {
			const ctx = await original(params);
			return {...ctx, guild: {...ctx.guild, roles: state.has(params.guildId) ? [state.get(params.guildId)!] : []}};
		});
	});
	afterAll(async () => {
		vi.restoreAllMocks();
		clearWorkerDependencies();
		await harness?.shutdown();
	});

	it('pages, confirms, settles and skips marked guilds on the next run', async () => {
		const result = await backfillSoundboardPermission(options());
		expect(result).toMatchObject({guilds: 3, updated: 3, failed: 0});
		expect(dispatch).toHaveBeenCalledTimes(3);
		for (const id of ids) expect(await marker(id)).not.toBeNull();
		expect(await backfillSoundboardPermission(options())).toMatchObject({skipped: 3, updated: 0});
		expect(dispatch).toHaveBeenCalledTimes(3);
	});
	it('visits all five guilds across pages of two', async () => {
		const owner = await createTestAccount(harness);
		for (let i = 0; i < 2; i++) {
			const guild = await createGuild(harness, owner.token, `Extra ${i}`);
			ids.push(createGuildID(BigInt(guild.id)));
		}
		dispatch.mockClear();
		expect(await backfillSoundboardPermission(options())).toMatchObject({
			guilds: 5,
			updated: 3,
			alreadySet: 2,
			failed: 0,
		});
		for (const id of ids) expect(await marker(id)).not.toBeNull();
		expect(dispatch).toHaveBeenCalledTimes(5);
	});
	it('continues after a conditional write fails and resumes the missing marker', async () => {
		const conditional = vi.spyOn(queries, 'executeConditional');
		conditional.mockRejectedValueOnce(new Error('write failed'));
		expect(await backfillSoundboardPermission(options())).toMatchObject({failed: 1, updated: 2});
		const missing = (await Promise.all(ids.map(marker))).filter((entry) => entry === null);
		expect(missing).toHaveLength(1);
		expect(await backfillSoundboardPermission(options())).toMatchObject({updated: 1, skipped: 2, failed: 0});
	});
	it('dispatches an already set role and marks a missing everyone role', async () => {
		const repo = getGuildRepository();
		const role = (await repo.getRole(guildIdToRoleId(ids[0]!), ids[0]!))!;
		await repo.upsertRole({...role.toRow(), permissions: role.permissions | Permissions.USE_SOUNDBOARD});
		await repo.deleteRole(ids[1]!, guildIdToRoleId(ids[1]!));
		expect(await backfillSoundboardPermission(options())).toMatchObject({alreadySet: 1, noEveryone: 1, updated: 1});
		for (const id of ids) expect(await marker(id)).not.toBeNull();
	});
	it('leaves channel permission overwrites unchanged', async () => {
		const guildId = ids[0]!;
		const channel = await createChannel(harness, ownerToken, guildId.toString(), 'Overwrites');
		const repo = getChannelRepository().channelData;
		const channelId = createChannelID(BigInt(channel.id));
		const stored = (await repo.findUnique(channelId))!;
		await repo.upsert({
			...stored.toRow(),
			permission_overwrites: new Map([
				[guildIdToRoleId(guildId), {type: 0, allow_: 0n, deny_: Permissions.USE_SOUNDBOARD}],
			]),
		});
		await backfillSoundboardPermission(options());
		expect((await repo.findUnique(channelId))!.permissionOverwrites.get(guildIdToRoleId(guildId))?.deny).toBe(
			Permissions.USE_SOUNDBOARD,
		);
	});
	it('reloads after a dropped dispatch and leaves failures resumable', async () => {
		dropped.add(ids[0]!);
		reload.mockImplementationOnce(async () => {});
		const first = await backfillSoundboardPermission(options());
		expect(first.failed).toBe(1);
		expect(await marker(ids[0]!)).toBeNull();
		expect(await marker(ids[1]!)).not.toBeNull();
		expect(await backfillSoundboardPermission(options())).toMatchObject({alreadySet: 1, skipped: 2, failed: 0});
		expect(await marker(ids[0]!)).not.toBeNull();
	});
	it('reapplies a write that straddled the first dispatch', async () => {
		const repo = getGuildRepository();
		const old = (await repo.getRole(guildIdToRoleId(ids[0]!), ids[0]!))!.toRow();
		const original = dispatch.getMockImplementation()!;
		dispatch.mockImplementationOnce(async (params: Parameters<typeof gateway.dispatchGuild>[0]) => {
			await repo.upsertRole({...old, name: 'Moderator edit'});
			await original(params);
		});
		expect(await backfillSoundboardPermission(options())).toMatchObject({updated: 3, reapplied: 1, failed: 0});
		const role = (await repo.getRole(guildIdToRoleId(ids[0]!), ids[0]!))!;
		expect(role.name).toBe('Moderator edit');
		expect(role.permissions & Permissions.USE_SOUNDBOARD).not.toBe(0n);
		expect(state.get(ids[0]!)?.name).toBe('Moderator edit');
		expect(now).toBeGreaterThanOrEqual(20);
	});
	it('retries a concurrent role edit without losing it', async () => {
		const repo = getGuildRepository();
		const original = repo.getRole.bind(repo);
		let edited = false;
		vi.spyOn(repo, 'getRole').mockImplementation(async (roleId, guildId) => {
			const result = await original(roleId, guildId);
			if (guildId === ids[0] && result && !edited) {
				edited = true;
				await repo.upsertRole({
					...result.toRow(),
					name: 'Moderator',
					permissions: result.permissions | Permissions.MANAGE_MESSAGES,
				});
			}
			return result;
		});
		expect(await backfillSoundboardPermission(options())).toMatchObject({updated: 3, failed: 0});
		const saved = (await original(guildIdToRoleId(ids[0]!), ids[0]!))!;
		expect(saved.name).toBe('Moderator');
		expect(saved.permissions & (Permissions.MANAGE_MESSAGES | Permissions.USE_SOUNDBOARD)).toBe(
			Permissions.MANAGE_MESSAGES | Permissions.USE_SOUNDBOARD,
		);
		expect(state.get(ids[0]!)?.name).toBe('Moderator');
	});
	it('leaves a failed dispatch unmarked and resumes with the stored role', async () => {
		const original = dispatch.getMockImplementation()!;
		let failed = false;
		dispatch.mockImplementation(async (params: Parameters<typeof gateway.dispatchGuild>[0]) => {
			if (params.guildId === ids[1] && !failed) {
				failed = true;
				throw new Error('dispatch failed');
			}
			await original(params);
		});
		expect(await backfillSoundboardPermission(options())).toMatchObject({failed: 1, updated: 2});
		expect(await marker(ids[1]!)).toBeNull();
		expect(await backfillSoundboardPermission(options())).toMatchObject({alreadySet: 1, skipped: 2, failed: 0});
	});
	it('sets the done key only after a failed job is resumed successfully', async () => {
		const savedDispatch = dispatch.getMockImplementation()!;
		let failed = false;
		dispatch.mockImplementation(async (params: Parameters<typeof gateway.dispatchGuild>[0]) => {
			if (params.guildId === ids[1] && !failed) {
				failed = true;
				throw new Error('dispatch failed');
			}
			await savedDispatch(params);
		});
		const kv = getWorkerDependencies().kvClient;
		const key = 'backfill:tetatet_soundboard_perm:done';
		await expect(task({}, createTestWorkerHelpers())).rejects.toThrow('failed for 1 guilds');
		expect(await kv.get(key)).toBeNull();
		expect(await marker(ids[1]!)).toBeNull();
		await task({}, createTestWorkerHelpers());
		expect(await kv.get(key)).not.toBeNull();
		expect(await marker(ids[1]!)).not.toBeNull();
	}, 30_000);
	it('stops after five conditional misses', async () => {
		const repo = getGuildRepository();
		const original = repo.getRole.bind(repo);
		let edits = 0;
		vi.spyOn(repo, 'getRole').mockImplementation(async (roleId, guildId) => {
			const result = await original(roleId, guildId);
			if (guildId === ids[0] && result) {
				await repo.upsertRole({...result.toRow(), name: `Edit ${++edits}`});
			}
			return result;
		});
		expect(await backfillSoundboardPermission(options())).toMatchObject({failed: 1, updated: 2});
		expect(await marker(ids[0]!)).toBeNull();
		expect(edits).toBe(6);
	});
	it('waits for a delayed gateway dispatch without reloading', async () => {
		const savedDispatch = dispatch.getMockImplementation()!;
		let pending: Parameters<typeof gateway.dispatchGuild>[0] | undefined;
		dispatch.mockImplementation(async (params: Parameters<typeof gateway.dispatchGuild>[0]) => {
			if (params.guildId === ids[0]) pending = params;
			else await savedDispatch(params);
		});
		const auth = vi.mocked(gateway.getGuildAuthContext);
		const savedAuth = auth.getMockImplementation()!;
		let reads = 0;
		auth.mockImplementation(async (params) => {
			if (params.guildId === ids[0] && ++reads === 3 && pending) await savedDispatch(pending);
			return savedAuth(params);
		});
		expect(await backfillSoundboardPermission(options())).toMatchObject({updated: 3, failed: 0});
		expect(reads).toBe(3);
		expect(reload).not.toHaveBeenCalled();
	});
	it('fails without a marker when every settled write is removed', async () => {
		const repo = getGuildRepository();
		const old = (await repo.getRole(guildIdToRoleId(ids[0]!), ids[0]!))!.toRow();
		const savedDispatch = dispatch.getMockImplementation()!;
		dispatch.mockImplementation(async (params: Parameters<typeof gateway.dispatchGuild>[0]) => {
			if (params.guildId === ids[0]) await repo.upsertRole({...old, name: 'Late edit'});
			await savedDispatch(params);
		});
		expect(await backfillSoundboardPermission(options())).toMatchObject({failed: 1, updated: 2, reapplied: 5});
		expect(await marker(ids[0]!)).toBeNull();
	});
	it('does not queue with a done key or held claim, and releases a failed claim', async () => {
		const kv = {get: vi.fn(), setnx: vi.fn(), del: vi.fn()};
		const worker = {addJob: vi.fn()};
		kv.get.mockResolvedValueOnce('done').mockResolvedValue(null);
		kv.setnx.mockResolvedValueOnce(false).mockResolvedValue(true);
		await queueSoundboardPermissionBackfill(kv, worker);
		await queueSoundboardPermissionBackfill(kv, worker);
		expect(worker.addJob).not.toHaveBeenCalled();
		worker.addJob.mockRejectedValueOnce(new Error('failed'));
		await expect(queueSoundboardPermissionBackfill(kv, worker)).rejects.toThrow('failed');
		expect(kv.del).toHaveBeenCalledWith('backfill:tetatet_soundboard_perm:queued');
	});
	it('registers its lane', () => {
		expect(() => validateLaneCompleteness(workerTasks)).not.toThrow();
	});
});
