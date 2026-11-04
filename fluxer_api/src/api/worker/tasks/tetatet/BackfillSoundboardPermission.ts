// SPDX-License-Identifier: AGPL-3.0-or-later

import {type GuildID, guildIdToRoleId} from '@app/api/BrandedTypes';
import {executeConditional} from '@app/api/database/CassandraQueryExecution';
import {Db} from '@app/api/database/CassandraTypes';
import {mapGuildRoleToResponse} from '@app/api/guild/GuildModel';
import {bumpGuildVisitorViewGeneration} from '@app/api/guild/visits/GuildVisitorViewGeneration';
import {Logger} from '@app/api/Logger';
import type {Guild} from '@app/api/models/Guild';
import {GuildRoles} from '@app/api/Tables';
import {getBackfillMarker, writeBackfillMarker} from '@app/api/worker/tasks/tetatet/TetatetBackfillTables';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import {WorkerQueueOverflowError} from '@app/api/worker/WorkerQueueOverflowError';
import type {WorkerService} from '@app/api/worker/WorkerService';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {SOUNDBOARD_PERMISSION_BACKFILL_NAME} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {IKVProvider} from '@pkgs/kv_client/src/IKVProvider';
import type {WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

const DONE_KEY = 'backfill:tetatet_soundboard_perm:done';
const CLAIM_KEY = 'backfill:tetatet_soundboard_perm:queued';
const MAX_WRITES = 5;

type Outcome = 'updated' | 'alreadySet';
type Pending = {guild: Guild; outcome: Outcome; settledAt: number; attempts: number};

export async function queueSoundboardPermissionBackfill(
	kvClient: Pick<IKVProvider, 'get' | 'setnx' | 'del'>,
	workerService: Pick<WorkerService, 'addJob'>,
): Promise<void> {
	if ((await kvClient.get(DONE_KEY)) !== null) return;
	if (!(await kvClient.setnx(CLAIM_KEY, '1', 6 * 60 * 60))) return;
	try {
		await workerService.addJob('tetatetBackfillSoundboardPermission', {});
	} catch (error) {
		await kvClient.del(CLAIM_KEY);
		if (!(error instanceof WorkerQueueOverflowError)) throw error;
		Logger.warn('Dropped the soundboard permission backfill job, jobs stream is at its limit');
	}
}

export async function backfillSoundboardPermission(
	opts: {
		now?: () => number;
		sleep?: (ms: number) => Promise<void>;
		pageSize?: number;
		settleMs?: number;
		confirmAttempts?: number;
		confirmDelayMs?: number;
	} = {},
): Promise<{
	guilds: number;
	updated: number;
	alreadySet: number;
	noEveryone: number;
	skipped: number;
	failed: number;
	reapplied: number;
}> {
	const {
		now = Date.now,
		sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
		pageSize = 500,
		settleMs = 10_000,
		confirmAttempts = 5,
		confirmDelayMs = 200,
	} = opts;
	const {guildRepository, gatewayService} = getWorkerDependencies();
	const summary = {guilds: 0, updated: 0, alreadySet: 0, noEveryone: 0, skipped: 0, failed: 0, reapplied: 0};
	const role = (guildId: GuildID) => guildRepository.getRole(guildIdToRoleId(guildId), guildId);
	const mark = (guildId: GuildID) => writeBackfillMarker(SOUNDBOARD_PERMISSION_BACKFILL_NAME, guildId, new Date(now()));
	const fail = (guildId: GuildID, error: unknown) => {
		summary.failed++;
		Logger.error({error, guildId: guildId.toString()}, 'Failed to backfill the soundboard permission');
	};
	async function prepare(pending: Pending): Promise<Pending | null> {
		const {guild} = pending;
		let current = await role(guild.id);
		while (current && (current.permissions & Permissions.USE_SOUNDBOARD) === 0n) {
			if (pending.attempts >= MAX_WRITES) throw new Error('soundboard permission write attempts exhausted');
			pending.attempts++;
			const row = current.toRow();
			const applied = await executeConditional(
				GuildRoles.conditionalPatchByPk(
					{guild_id: guild.id, role_id: guildIdToRoleId(guild.id)},
					{permissions: Db.set(row.permissions | Permissions.USE_SOUNDBOARD), version: Db.set(row.version + 1)},
					{version: row.version, permissions: row.permissions},
				),
			);
			if (applied) {
				pending.outcome = 'updated';
				await bumpGuildVisitorViewGeneration(guild.id);
				break;
			}
			current = await role(guild.id);
		}
		if (!current) {
			await mark(guild.id);
			summary.noEveryone++;
			return null;
		}
		const fresh = await role(guild.id);
		if (!fresh) {
			await mark(guild.id);
			summary.noEveryone++;
			return null;
		}
		await gatewayService.dispatchGuild({
			guildId: guild.id,
			event: 'GUILD_ROLE_UPDATE_BULK',
			data: {roles: [mapGuildRoleToResponse(fresh)]},
		});
		const confirmed = async () => {
			const ctx = await gatewayService.getGuildAuthContext({guildId: guild.id, userId: guild.ownerId});
			const everyone = ctx.guild.roles?.find((entry) => entry.id === guild.id.toString());
			return everyone !== undefined && (BigInt(everyone.permissions) & Permissions.USE_SOUNDBOARD) !== 0n;
		};
		let ok = false;
		for (let i = 0; i < confirmAttempts; i++) {
			if (i > 0) await sleep(confirmDelayMs);
			if (await confirmed()) {
				ok = true;
				break;
			}
		}
		if (!ok) {
			await gatewayService.reloadGuild(guild.id);
			if (!(await confirmed())) throw new Error('gateway did not confirm the soundboard permission');
		}
		pending.settledAt = now();
		return pending;
	}
	let cursor: GuildID | undefined;
	while (true) {
		const page = await guildRepository.listAllGuildsPaginated(pageSize, cursor);
		let pending: Array<Pending> = [];
		for (const guild of page) {
			summary.guilds++;
			try {
				if (await getBackfillMarker(SOUNDBOARD_PERMISSION_BACKFILL_NAME, guild.id)) {
					summary.skipped++;
					continue;
				}
				const item = await prepare({guild, outcome: 'alreadySet', settledAt: 0, attempts: 0});
				if (item) pending.push(item);
			} catch (error) {
				fail(guild.id, error);
			}
		}
		while (pending.length > 0) {
			const delay = Math.max(...pending.map((item) => item.settledAt)) + settleMs - now();
			if (delay > 0) await sleep(delay);
			const next: Array<Pending> = [];
			for (const item of pending) {
				try {
					const current = await role(item.guild.id);
					if (!current) {
						await mark(item.guild.id);
						summary.noEveryone++;
					} else if ((current.permissions & Permissions.USE_SOUNDBOARD) !== 0n) {
						await mark(item.guild.id);
						summary[item.outcome]++;
					} else {
						summary.reapplied++;
						Logger.info({guildId: item.guild.id.toString()}, 'Reapplying the soundboard permission');
						const refreshed = await prepare(item);
						if (refreshed) next.push(refreshed);
					}
				} catch (error) {
					fail(item.guild.id, error);
				}
			}
			pending = next;
		}
		if (page.length < pageSize) break;
		cursor = page[page.length - 1]!.id;
	}
	Logger.info(summary, 'Backfilled the soundboard permission');
	return summary;
}

const task: WorkerTaskHandler = async () => {
	const summary = await backfillSoundboardPermission();
	if (summary.failed > 0) throw new Error(`Soundboard permission backfill failed for ${summary.failed} guilds`);
	await getWorkerDependencies().kvClient.set(DONE_KEY, new Date().toISOString());
};
export default task;
