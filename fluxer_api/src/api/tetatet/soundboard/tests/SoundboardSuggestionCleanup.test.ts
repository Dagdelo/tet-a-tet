// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {acceptInvite, createChannelInvite, leaveGuild} from '@app/api/guild/tests/GuildTestUtils';
import {getGuildRepository, getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {runPruneSoundboardReferences} from '@app/api/worker/tasks/tetatet/PruneSoundboardReferences';
import {runReconcileSoundboardQuotas} from '@app/api/worker/tasks/tetatet/ReconcileSoundboardQuotas';
import {runSweepSoundboardObjects} from '@app/api/worker/tasks/tetatet/SweepSoundboardObjects';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {SoundboardSuggestionEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {afterEach, expect, it, vi} from 'vitest';
import {cleanSoundboardAccount, deleteSoundboardAccountData, runAccountSettlePass} from '../SoundboardAccountDeletion';
import {purgeSoundboardGuildSounds} from '../SoundboardGuildSoundService';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {getSoundboardDeps} from '../SoundboardServices';
import {SoundboardSuggestionRepository, SUGGESTION_INDEX_STALE_AFTER_MS} from '../SoundboardSuggestionRepository';
import {closeSuggestion} from '../SoundboardSuggestionService';
import {setSuggestionsAllowed, setupSoundboardGuild, suggestGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => {
	vi.restoreAllMocks();
	clearWorkerDependencies();
	resetSoundboardTestServices();
});

it('withdraws an account’s suggestions in two communities and drops member scopes', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const first = await setupSoundboardGuild(harness);
		const second = await setupSoundboardGuild(harness);
		const invite = await createChannelInvite(harness, second.owner.token, second.guild.system_channel_id!);
		await acceptInvite(harness, first.plain.token, invite.code);
		const ids: Array<bigint> = [];
		for (const ctx of [first, second]) {
			await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
			const response = await suggestGuildSound(harness, first.plain.token, ctx.guild.id, ctx.channel.id);
			expect(response.status).toBe(201);
			ids.push(BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id));
		}
		const userId = BigInt(first.plain.userId);
		await deleteSoundboardAccountData(userId);
		await cleanSoundboardAccount(userId);
		for (const [i, ctx] of [first, second].entries()) {
			expect(await new SoundboardRepository().getSound(ids[i])).toMatchObject({
				state: 'deleted',
				approval: 'withdrawn',
			});
			expect(await deps.kv.getQuota(`sugm:${ctx.guild.id}:${userId}`)).toBeNull();
			expect(await deps.kv.getQuota(`sug:${ctx.guild.id}`)).toBe(0);
		}
		expect(await new SoundboardSuggestionRepository().listIndexForUser(userId)).toEqual([]);
	} finally {
		await harness.shutdown();
	}
});

it('preserves an in-flight index for account cleanup and prune until the sound is written', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	let release!: () => void;
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		let reached!: () => void;
		const started = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const upload = harness.storageService.uploadObject.bind(harness.storageService);
		vi.spyOn(harness.storageService, 'uploadObject').mockImplementation(async (params) => {
			reached();
			await gate;
			return upload(params);
		});
		const pending = suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		await started;
		const index = new SoundboardSuggestionRepository();
		const userId = BigInt(ctx.plain.userId);
		const [row] = await index.listIndexForUser(userId);
		expect(row).toBeDefined();
		await expect(deleteSoundboardAccountData(userId)).rejects.toThrow('unfinished');
		const logs = vi.spyOn(sharedTestLogger, 'info');
		await runPruneSoundboardReferences(new Date(getSoundboardDeps().now()));
		expect(
			(logs.mock.calls as Array<Array<unknown>>).find((call) => call[1] === 'Pruned soundboard references')?.[0],
		).toMatchObject({
			skipped: 1,
			suggestionIndexRemoved: 0,
		});
		expect(await index.listIndexForUser(userId)).toHaveLength(1);
		release();
		expect((await pending).status).toBe(201);
		expect(await runAccountSettlePass(new Date(getSoundboardDeps().now()))).toMatchObject({pending: 1, errors: 0});
		expect(await new SoundboardRepository().getSound(row.sound_id)).toMatchObject({
			approval: 'withdrawn',
			state: 'deleted',
		});
		expect(await index.listIndexForUser(userId)).toEqual([]);
		deps.setNow(getSoundboardDeps().now() + 3_600_001);
		expect(await runAccountSettlePass(new Date(getSoundboardDeps().now()))).toMatchObject({settled: 1, errors: 0});
	} finally {
		release?.();
		await harness.shutdown();
	}
});

it('prunes expired and decided indexes and withdraws suggestions from former members', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		const index = new SoundboardSuggestionRepository();
		const userId = BigInt(ctx.plain.userId);
		await index.insertIndex({
			user_id: userId,
			sound_id: 1n,
			guild_id: BigInt(ctx.guild.id),
			created_at: new Date(getSoundboardDeps().now() - SUGGESTION_INDEX_STALE_AFTER_MS - 1),
		});
		await leaveGuild(harness, ctx.plain.token, ctx.guild.id);
		const logs = vi.spyOn(sharedTestLogger, 'info');
		await runPruneSoundboardReferences(new Date(getSoundboardDeps().now()));
		expect(await new SoundboardRepository().getSound(id)).toMatchObject({state: 'deleted', approval: 'withdrawn'});
		expect(await index.listIndexForUser(userId)).toEqual([]);
		expect(
			(logs.mock.calls as Array<Array<unknown>>).find((call) => call[1] === 'Pruned soundboard references')?.[0],
		).toMatchObject({
			suggestionIndexRemoved: 1,
			suggestionsWithdrawn: 1,
			errors: 0,
		});
	} finally {
		await harness.shutdown();
	}
});

it.each(['left', 'kicked', 'banned', 'rejoined'] as const)(
	'lazily withdraws a suggestion when the suggester %s',
	async (membership) => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const ctx = await setupSoundboardGuild(harness);
			await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
			deps.setNow(Date.now() + 1000);
			const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
			expect(response.status).toBe(201);
			const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
			const invite =
				membership === 'rejoined'
					? await createChannelInvite(harness, ctx.owner.token, ctx.guild.system_channel_id!)
					: null;
			if (membership === 'left' || membership === 'rejoined') {
				await leaveGuild(harness, ctx.plain.token, ctx.guild.id);
			} else {
				const removal = await harness.requestJson({
					method: membership === 'kicked' ? 'DELETE' : 'PUT',
					path:
						membership === 'kicked'
							? `/guilds/${ctx.guild.id}/members/${ctx.plain.userId}`
							: `/guilds/${ctx.guild.id}/bans/${ctx.plain.userId}`,
					headers: {authorization: ctx.owner.token},
					...(membership === 'banned' ? {body: {}} : {}),
				});
				expect(removal.status).toBe(204);
			}
			if (invite) {
				await acceptInvite(harness, ctx.plain.token, invite.code);
				const guildRepo = getGuildRepository();
				const guildId = createGuildID(BigInt(ctx.guild.id));
				const userId = createUserID(BigInt(ctx.plain.userId));
				const member = (await guildRepo.getMember(guildId, userId))!;
				const sound = (await new SoundboardRepository().getSound(id))!;
				await guildRepo.upsertMember({...member.toRow(), joined_at: new Date(sound.created_at.getTime() + 1)});
			}
			const list = await harness.requestJson({
				path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`,
				headers: {authorization: ctx.creator.token},
			});
			expect(list.status).toBe(200);
			expect(await list.json()).toMatchObject({suggestions: []});
			expect(await new SoundboardRepository().getSound(id)).toMatchObject({state: 'deleted', approval: 'withdrawn'});
			expect(await new SoundboardSuggestionRepository().listIndexForUser(BigInt(ctx.plain.userId))).toEqual([]);
			expect(await deps.kv.getQuota(`sug:${ctx.guild.id}`)).toBe(0);
			expect(await deps.kv.getQuota(`sugm:${ctx.guild.id}:${ctx.plain.userId}`)).toBe(0);
		} finally {
			await harness.shutdown();
		}
	},
);

it('prunes a kicked member’s suggestion', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		expect(response.status).toBe(201);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		const kick = await harness.requestJson({
			method: 'DELETE',
			path: `/guilds/${ctx.guild.id}/members/${ctx.plain.userId}`,
			headers: {authorization: ctx.owner.token},
		});
		expect(kick.status).toBe(204);
		await runPruneSoundboardReferences();
		expect(await new SoundboardRepository().getSound(id)).toMatchObject({state: 'deleted', approval: 'withdrawn'});
		expect(await new SoundboardSuggestionRepository().listIndexForUser(BigInt(ctx.plain.userId))).toEqual([]);
	} finally {
		await harness.shutdown();
	}
});

it('purges pending suggestions and their index and suggestion quotas', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const ids: Array<bigint> = [];
		for (let i = 0; i < 2; i++) {
			const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
			ids.push(BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id));
		}
		await purgeSoundboardGuildSounds(createGuildID(BigInt(ctx.guild.id)));
		for (const id of ids) expect((await new SoundboardRepository().getSound(id))?.state).toBe('deleted');
		expect(await new SoundboardSuggestionRepository().listIndexForUser(createUserID(BigInt(ctx.plain.userId)))).toEqual(
			[],
		);
		expect(await deps.kv.getQuota(`sug:${ctx.guild.id}`)).toBe(0);
		expect(await deps.kv.getQuota(`sugm:${ctx.guild.id}:${ctx.plain.userId}`)).toBe(0);
		expect(await deps.kv.getQuota(`guild:${ctx.guild.id}`)).toBeNull();
	} finally {
		await harness.shutdown();
	}
});

it('keeps the write-gap index until expiry when the upload misses its deadline', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	let release!: () => void;
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		let reached!: () => void;
		const started = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const upload = harness.storageService.uploadObject.bind(harness.storageService);
		vi.spyOn(harness.storageService, 'uploadObject').mockImplementation(async (params) => {
			reached();
			await gate;
			return upload(params);
		});
		const pending = suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		await started;
		const index = new SoundboardSuggestionRepository();
		const userId = BigInt(ctx.plain.userId);
		const [row] = await index.listIndexForUser(userId);
		await expect(deleteSoundboardAccountData(userId)).rejects.toThrow('unfinished');
		// Simulate a failed best-effort index deletion after the rejected upload.
		const deletion = vi
			.spyOn(SoundboardSuggestionRepository.prototype, 'deleteIndex')
			.mockRejectedValueOnce(new Error('injected'));
		deps.setNow(row.created_at.getTime() + 600_001);
		release();
		expect((await pending).status).toBe(503);
		deletion.mockRestore();
		expect(await new SoundboardRepository().getSound(row.sound_id)).toBeNull();
		expect(await index.listIndexForUser(userId)).toHaveLength(1);
		deps.setNow(row.created_at.getTime() + SUGGESTION_INDEX_STALE_AFTER_MS + 1);
		await runPruneSoundboardReferences(new Date(getSoundboardDeps().now()));
		expect(await index.listIndexForUser(userId)).toEqual([]);
		expect(await runAccountSettlePass(new Date(getSoundboardDeps().now()))).toMatchObject({pending: 1, errors: 0});
	} finally {
		release?.();
		await harness.shutdown();
	}
});

it('prunes a stale decided index and withdraws a previous membership after rejoining', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({guildRepository: getGuildRepository()});
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const suggest = () => suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		const first = BigInt(SoundboardSuggestionEntry.parse(await (await suggest()).json()).sound.id);
		const second = BigInt(SoundboardSuggestionEntry.parse(await (await suggest()).json()).sound.id);
		const sounds = new SoundboardRepository();
		const approved = (await sounds.getSound(second))!;
		await sounds.updateSound({...approved, state: 'live', approval: 'approved'});
		const invite = await createChannelInvite(harness, ctx.owner.token, ctx.guild.system_channel_id!);
		await leaveGuild(harness, ctx.plain.token, ctx.guild.id);
		await acceptInvite(harness, ctx.plain.token, invite.code);
		const guildRepo = getGuildRepository();
		const guildId = createGuildID(BigInt(ctx.guild.id));
		const userId = createUserID(BigInt(ctx.plain.userId));
		const member = (await guildRepo.getMember(guildId, userId))!;
		await guildRepo.upsertMember({...member.toRow(), joined_at: new Date(approved.created_at.getTime() + 1)});
		await runPruneSoundboardReferences();
		expect(await sounds.getSound(first)).toMatchObject({state: 'deleted', approval: 'withdrawn'});
		expect(await sounds.getSound(second)).toMatchObject({state: 'live', approval: 'approved'});
		expect(await new SoundboardSuggestionRepository().listIndexForUser(userId)).toEqual([]);
	} finally {
		await harness.shutdown();
	}
});

it('retries a failed suggestion cleanup from the account settle pass', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		const failure = vi.spyOn(deps.kv, 'markDeleting').mockRejectedValueOnce(new Error('injected'));
		const userId = BigInt(ctx.plain.userId);
		await expect(deleteSoundboardAccountData(userId)).rejects.toThrow('unfinished');
		expect(await new SoundboardSuggestionRepository().listIndexForUser(userId)).toHaveLength(1);
		failure.mockRestore();
		expect(await runAccountSettlePass(new Date(getSoundboardDeps().now()))).toMatchObject({pending: 1, errors: 0});
		expect(await new SoundboardRepository().getSound(id)).toMatchObject({state: 'deleted', approval: 'withdrawn'});
	} finally {
		await harness.shutdown();
	}
});

it('reconciles both suggestion quotas to pending sounds', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		expect((await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).status).toBe(201);
		const scopes = [`sug:${ctx.guild.id}`, `sugm:${ctx.guild.id}:${ctx.plain.userId}`];
		for (const scope of scopes) {
			await deps.kv.reserveQuota(scope, 100, 'corrupt', getSoundboardDeps().now());
			await deps.kv.commitQuota(scope, 'corrupt');
			expect(await deps.kv.getQuota(scope)).toBe(2);
		}
		await runReconcileSoundboardQuotas(new Date(getSoundboardDeps().now()));
		for (const scope of scopes) expect(await deps.kv.getQuota(scope)).toBe(1);
	} finally {
		await harness.shutdown();
	}
});

it.each([false, true])('settles a suggestion written after closure (first cleanup fails: %s)', async (failClean) => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	let release!: () => void;
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		let reached!: () => void;
		const started = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const upload = harness.storageService.uploadObject.bind(harness.storageService);
		vi.spyOn(harness.storageService, 'uploadObject').mockImplementation(async (params) => {
			reached();
			await gate;
			return upload(params);
		});
		const request = suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		await started;
		const userId = BigInt(ctx.plain.userId);
		const index = new SoundboardSuggestionRepository();
		const [row] = await index.listIndexForUser(userId);
		vi.spyOn(getUserRepository(), 'findUnique').mockResolvedValueOnce(null);
		const failure = failClean ? vi.spyOn(deps.kv, 'markDeleting').mockRejectedValueOnce(new Error('injected')) : null;
		release();
		const response = await request;
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
		if (failClean) {
			expect(await index.listIndexForUser(userId)).toHaveLength(1);
			expect(await new SoundboardRepository().getSound(row.sound_id)).toMatchObject({state: 'pending'});
			failure?.mockRestore();
			await runAccountSettlePass(new Date(getSoundboardDeps().now()));
		}
		expect(await index.listIndexForUser(userId)).toEqual([]);
		expect(await new SoundboardRepository().getSound(row.sound_id)).toMatchObject({
			state: 'deleted',
			approval: 'withdrawn',
		});
	} finally {
		release?.();
		await harness.shutdown();
	}
});

it('finishes a stuck rejected suggestion without touching the guild quota', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		const sounds = new SoundboardRepository();
		const row = (await sounds.getSound(id))!;
		const failed = vi.spyOn(harness.storageService, 'uploadObject').mockRejectedValueOnce(new Error('injected'));
		await expect(
			closeSuggestion(row, {approval: 'rejected', reviewedBy: BigInt(ctx.creator.userId), reason: null}),
		).rejects.toThrow('injected');
		failed.mockRestore();
		expect(await sounds.getSound(id)).toMatchObject({state: 'deleting', approval: 'rejected'});
		deps.setNow(getSoundboardDeps().now() + 600_001);
		await runSweepSoundboardObjects(
			new Date(getSoundboardDeps().now()),
			new Date(getSoundboardDeps().now()).toISOString().slice(0, 10),
		);
		expect(await sounds.getSound(id)).toMatchObject({state: 'deleted', approval: 'rejected'});
		expect(await deps.kv.getQuota(`sug:${ctx.guild.id}`)).toBe(0);
		expect(await deps.kv.getQuota(`sugm:${ctx.guild.id}:${ctx.plain.userId}`)).toBe(0);
		expect(await deps.kv.getQuota(`guild:${ctx.guild.id}`)).toBeNull();
	} finally {
		await harness.shutdown();
	}
});

it('keeps the index when the sound lock stays busy and settles after it is released', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	let release!: () => void;
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		let reached!: () => void;
		const started = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const held = deps.kv.withLock(`sb:sound:${id}`, 30, async () => {
			reached();
			await gate;
		});
		await started;
		const userId = BigInt(ctx.plain.userId);
		await expect(deleteSoundboardAccountData(userId)).rejects.toThrow('unfinished');
		expect(await new SoundboardSuggestionRepository().listIndexForUser(userId)).toHaveLength(1);
		release();
		await held;
		expect(await runAccountSettlePass(new Date(getSoundboardDeps().now()))).toMatchObject({pending: 1, errors: 0});
		expect(await new SoundboardRepository().getSound(id)).toMatchObject({state: 'deleted', approval: 'withdrawn'});
	} finally {
		release?.();
		await harness.shutdown();
	}
}, 30_000);

it('prunes banned members and deleted communities while preserving a current member', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const guildRepo = getGuildRepository();
		setWorkerDependenciesForTest({guildRepository: guildRepo});
		const banned = await setupSoundboardGuild(harness);
		const gone = await setupSoundboardGuild(harness);
		const current = await setupSoundboardGuild(harness);
		deps.setNow(Date.now() + 1000);
		const ids: Array<bigint> = [];
		for (const ctx of [banned, gone, current]) {
			await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
			const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
			expect(response.status).toBe(201);
			ids.push(BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id));
		}
		const ban = await harness.requestJson({
			method: 'PUT',
			path: `/guilds/${banned.guild.id}/bans/${banned.plain.userId}`,
			headers: {authorization: banned.owner.token},
			body: {},
		});
		expect(ban.status).toBe(204);
		const find = guildRepo.findUnique.bind(guildRepo);
		vi.spyOn(guildRepo, 'findUnique').mockImplementation((id) =>
			id === BigInt(gone.guild.id) ? Promise.resolve(null) : find(id),
		);
		await runPruneSoundboardReferences();
		const sounds = new SoundboardRepository();
		expect(await sounds.getSound(ids[0])).toMatchObject({state: 'deleted', approval: 'withdrawn'});
		expect(await sounds.getSound(ids[1])).toMatchObject({state: 'deleted', approval: 'withdrawn'});
		expect(await sounds.getSound(ids[2])).toMatchObject({state: 'pending', approval: 'pending'});
	} finally {
		await harness.shutdown();
	}
});

it('settles an expired write-gap index when no sound was inserted', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		const userId = BigInt(ctx.plain.userId);
		const index = new SoundboardSuggestionRepository();
		const created = getSoundboardDeps().now();
		await index.insertIndex({
			user_id: userId,
			sound_id: 1n,
			guild_id: BigInt(ctx.guild.id),
			created_at: new Date(created),
		});
		await expect(deleteSoundboardAccountData(userId)).rejects.toThrow('unfinished');
		deps.setNow(created + SUGGESTION_INDEX_STALE_AFTER_MS + 1);
		expect(await runAccountSettlePass(new Date(getSoundboardDeps().now()))).toMatchObject({pending: 1, errors: 0});
		expect(await index.listIndexForUser(userId)).toEqual([]);
		deps.setNow(created + 3_600_001);
		expect(await runAccountSettlePass(new Date(getSoundboardDeps().now()))).toMatchObject({settled: 1, errors: 0});
	} finally {
		await harness.shutdown();
	}
});
