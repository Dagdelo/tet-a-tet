// SPDX-License-Identifier: AGPL-3.0-or-later
import {createHash} from 'node:crypto';
import {createTestAccount, type TestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {createUserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {createFriendship, createGroupDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {deleteOneOrMany} from '@app/api/database/CassandraQueryExecution';
import {FavoriteMemeRepository} from '@app/api/favorite_meme/FavoriteMemeRepository';
import {setInjectedGatewayService} from '@app/api/middleware/ServiceRegistry';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {type ApiTestHarness, createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {sharedTestLogger} from '@app/api/test/mocks/NoopLogger';
import {setPendingDeletionAt} from '@app/api/user/tests/UserTestUtils';
import publishSoundboardUserState from '@app/api/worker/tasks/tetatet/PublishSoundboardUserState';
import {runReconcileSoundboardQuotas} from '@app/api/worker/tasks/tetatet/ReconcileSoundboardQuotas';
import {runSweepSoundboardObjects} from '@app/api/worker/tasks/tetatet/SweepSoundboardObjects';
import {clearWorkerDependencies, setWorkerDependenciesForTest} from '@app/api/worker/WorkerContext';
import {UserFlags} from '@fluxer/constants/src/UserConstants';
import {
	SOUNDBOARD_MAX_PERSONAL_SOUNDS,
	SOUNDBOARD_PLAY_MAX_AGE_MS,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {afterEach, describe, expect, it, vi} from 'vitest';
import * as accountDeletion from '../SoundboardAccountDeletion';
import {deleteSoundboardAccountData} from '../SoundboardAccountDeletion';
import {
	soundboardObjectKey,
	soundboardReportEvidenceKey,
	soundboardTombstoneKey,
	soundLockKey,
} from '../SoundboardKeys';
import {PLAY_ISSUE_DEADLINE_MS} from '../SoundboardPlayService';
import {SoundboardReferenceRepository} from '../SoundboardReferenceRepository';
import {SoundboardReportRepository} from '../SoundboardReportRepository';
import {copySoundReportEvidence} from '../SoundboardReportService';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {getSoundboardDeps, setSoundboardDepsForTesting} from '../SoundboardServices';
import {upload as uploadSound} from '../SoundboardSoundService';
import {TetatetSound, type TetatetSoundRow} from '../SoundboardTables';
import {addFavorite} from '../SoundboardUserStateService';
import {CallGateway, setupGuildCall} from '../testing/SoundboardCallGateway';
import {setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {reportSoundBody} from '../testing/SoundboardReportFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

const DAY = 86_400_000;
const QUIET_MS = PLAY_ISSUE_DEADLINE_MS + SOUNDBOARD_PLAY_MAX_AGE_MS + 1000;
const repo = new SoundboardRepository();
const refs = new SoundboardReferenceRepository();
const realSetTimeout = globalThis.setTimeout;
const realSleep = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));

interface Ctx {
	harness: ApiTestHarness;
	services: Awaited<ReturnType<typeof installSoundboardTestServices>>;
	start: number;
	now: () => number;
}
let ctx: Ctx;
const timers: Array<{at: number; fn: () => void}> = [];
const waits: Array<number> = [];
let sequence = 0;

afterEach(() => {
	vi.restoreAllMocks();
	clearWorkerDependencies();
	resetSoundboardTestServices();
	timers.length = 0;
	waits.length = 0;
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	return {promise, resolve};
}

async function until(condition: () => Promise<boolean> | boolean, label = 'condition'): Promise<void> {
	for (let i = 0; i < 1000; i++) {
		if (await condition()) return;
		await realSleep(5);
	}
	throw new Error(`timed out waiting for ${label}`);
}

/** Waits and lock retries of the account clean run on the test clock instead of real time. */
function installVirtualTimers(): void {
	vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...args: Array<unknown>) => {
		const stack = (new Error().stack ?? '').split('\n').slice(0, 5).join('\n');
		if ((ms ?? 0) >= 100 && /SoundboardAccountDeletion\.ts|SoundboardSoundService\.ts/.test(stack)) {
			waits.push(ms ?? 0);
			timers.push({at: ctx.now() + (ms ?? 0), fn: () => fn(...(args as []))});
			return 0 as unknown as ReturnType<typeof setTimeout>;
		}
		return realSetTimeout(fn, ms, ...(args as []));
	}) as unknown as typeof setTimeout);
}

async function boot(): Promise<Ctx> {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	const services = await installSoundboardTestServices(harness);
	setWorkerDependenciesForTest({storageService: harness.storageService});
	const start = Date.now();
	services.setNow(start);
	const now = getSoundboardDeps().now;
	ctx = {harness, services, start, now};
	installVirtualTimers();
	return ctx;
}

async function advanceTo(target: number): Promise<void> {
	for (;;) {
		const due = timers.filter((timer) => timer.at <= target).sort((a, b) => a.at - b.at)[0];
		if (!due) break;
		timers.splice(timers.indexOf(due), 1);
		ctx.services.setNow(Math.max(ctx.now(), due.at));
		due.fn();
		await realSleep(20);
	}
	ctx.services.setNow(target);
	await realSleep(20);
}

/** Runs a promise to completion, firing the earliest pending virtual timer whenever the run is idle. */
async function settle<T>(promise: Promise<T>): Promise<T> {
	let done = false;
	promise.then(
		() => {
			done = true;
		},
		() => {
			done = true;
		},
	);
	while (!done) {
		await realSleep(10);
		if (done) break;
		const next = [...timers].sort((a, b) => a.at - b.at)[0];
		if (next) await advanceTo(next.at);
	}
	return promise;
}

function track<T>(promise: Promise<T>) {
	let done = false;
	promise.then(
		() => {
			done = true;
		},
		() => {
			done = true;
		},
	);
	return {promise, isDone: () => done};
}

const wav = () =>
	Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200, amplitude: 0.001 + ++sequence / 10000})).toString(
		'base64',
	);

async function upload(account: TestAccount): Promise<string> {
	const response = await ctx.harness.requestJson({
		method: 'POST',
		path: '/tetatet/soundboard/@me/sounds',
		headers: {authorization: account.token},
		body: {name: 'sound', audio: wav()},
	});
	expect(response.status).toBe(201);
	return ((await response.json()) as {id: string}).id;
}

function uploadRaw(account: TestAccount) {
	return ctx.harness.requestJson({
		method: 'POST',
		path: '/tetatet/soundboard/@me/sounds',
		headers: {authorization: account.token},
		body: {name: 'late', audio: wav()},
	});
}

const routeDelete = (account: TestAccount, soundId: string) =>
	ctx.harness.requestJson({
		method: 'DELETE',
		path: `/tetatet/soundboard/@me/sounds/${soundId}`,
		headers: {authorization: account.token},
	});

async function seedSound(owner: bigint, state: TetatetSoundRow['state'] = 'live', retainUntil: Date | null = null) {
	const id = BigInt(`1${String(++sequence).padStart(17, '0')}`);
	const hash = createHash('sha256').update(`seed-${sequence}`).digest('hex');
	const now = new Date(ctx.now());
	const row: TetatetSoundRow = {
		sound_id: id,
		owner_kind: 'user',
		owner_id: owner,
		creator_id: owner,
		name: 'seed',
		emoji: null,
		hash,
		size_bytes: 10,
		duration_ms: 200,
		sample_rate: 48000,
		is_default: false,
		state,
		approval: null,
		reviewed_by: null,
		reviewed_at: null,
		review_reason: null,
		created_at: now,
		updated_at: now,
		deleted_at: state === 'deleted' ? now : null,
		retain_until: retainUntil,
	};
	await repo.insertSound(row);
	await repo.upsertObjectRef({hash, sound_id: id, retain_until: retainUntil, pending_since: null});
	await ctx.harness.storageService.uploadObject({
		bucket: Config.s3.buckets.cdn,
		key: soundboardObjectKey(hash),
		body: new Uint8Array([1]),
	});
	if (state === 'deleting') await ctx.services.kv.markDeleting(String(id), ctx.now());
	return row;
}

function startDeletion(account: TestAccount, schedule = true): Promise<Response> {
	return (async () => {
		if (schedule) await setPendingDeletionAt(ctx.harness, account.userId, new Date(Date.now() - 60_000));
		return ctx.harness.requestJson({method: 'POST', path: `/test/worker/process-pending-deletion/${account.userId}`});
	})();
}

async function deleteAccount(account: TestAccount, schedule = true): Promise<Response> {
	return settle(startDeletion(account, schedule));
}

async function isAnonymized(account: TestAccount): Promise<boolean> {
	const user = await getUserRepository().findUnique(createUserID(BigInt(account.userId)));
	return user !== null && (user.flags & UserFlags.DELETED) !== 0n;
}

async function quotaGone(scope: string): Promise<void> {
	const {kv} = ctx.services;
	expect(await kv.getQuota(scope)).toBeNull();
	expect(await kv.getQuotaVersion(scope)).toBe(0);
	expect(await kv.listQuotaScopes()).not.toContain(scope);
}

const tombstone = (soundId: string | bigint) =>
	ctx.harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardTombstoneKey(String(soundId)));
const cdnObject = (hash: string) =>
	ctx.harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardObjectKey(hash));
const tombstoneWrites = () =>
	ctx.harness.storageService.uploadObjectSpy.mock.calls.filter((call: Array<{key: string}>) =>
		call[0].key.startsWith('soundboard/tombstones/'),
	).length;
const setEvict = (evict: (request: unknown) => Promise<void>) =>
	setSoundboardDepsForTesting({
		kv: ctx.services.kv,
		now: ctx.now,
		probe: (base64) => ctx.services.probe(base64),
		evict: evict as never,
	});
const settleRow = async (userId: string | bigint) =>
	(await new SoundboardRepository().listAccountSettles(500, null)).find((row) => row.user_id === BigInt(userId)) ??
	null;
const sweepLog = () => {
	const info = vi.spyOn(sharedTestLogger, 'info');
	return () =>
		(info.mock.calls as Array<Array<unknown>>)
			.filter((call) => call[1] === 'Soundboard object sweep completed')
			.map((call) => call[0] as Record<string, number>);
};

describe('soundboard account deletion', () => {
	it('handles accounts without sounds', async () => {
		const c = await boot();
		try {
			const idle = await createTestAccount(c.harness);
			const touched = await createTestAccount(c.harness);
			await c.harness.requestJson({path: '/tetatet/soundboard/@me', headers: {authorization: touched.token}});
			c.harness.storageService.uploadObjectSpy.mockClear();
			for (const account of [idle, touched]) {
				expect((await deleteAccount(account)).status).toBe(200);
				expect(await isAnonymized(account)).toBe(true);
				await quotaGone(`user:${account.userId}`);
				await quotaGone(`fav:${account.userId}`);
			}
			expect(tombstoneWrites()).toBe(0);
			expect(c.services.evictions).toEqual([]);
		} finally {
			await c.harness.shutdown();
		}
	});

	it('deletes one personal sound and the account state', async () => {
		const c = await boot();
		try {
			const {creator, plain, guild} = await setupSoundboardGuild(c.harness);
			const community = (await (await uploadGuildSound(c.harness, creator.token, guild.id)).json()) as {id: string};
			const x = await upload(plain);
			const hash = (await repo.getSound(BigInt(x)))!.hash;
			expect(
				(
					await c.harness.requestJson({
						method: 'PUT',
						path: `/tetatet/soundboard/@me/favorites/${community.id}`,
						headers: {authorization: plain.token},
					})
				).status,
			).toBe(200);
			expect(
				(
					await c.harness.requestJson({
						method: 'PATCH',
						path: '/tetatet/soundboard/@me/settings',
						headers: {authorization: plain.token},
						body: {volume: 150},
					})
				).status,
			).toBe(200);
			await refs.putScopePins(BigInt(plain.userId), 'dm', [null], 0, new Date(c.now()));
			await c.services.kv.recordRecentPlay(plain.userId, x, c.now());
			c.services.evictions.length = 0;
			const clockAtDelete = c.now();
			expect((await deleteAccount(plain)).status).toBe(200);
			const row = (await repo.getSound(BigInt(x)))!;
			expect(row.state).toBe('deleted');
			expect(row.retain_until!.getTime()).toBe(clockAtDelete + 30 * DAY);
			expect(await tombstone(x)).not.toBeNull();
			expect(c.services.evictions).toEqual([{sound_ids: [x], hashes: [hash]}]);
			expect(await cdnObject(hash)).not.toBeNull();
			expect((await repo.listObjectRefs(hash)).find((ref) => ref.sound_id === BigInt(x))?.retain_until).toEqual(
				row.retain_until,
			);
			expect(await repo.listRetention(row.retain_until!.toISOString().slice(0, 10))).toHaveLength(1);
			expect(await c.services.kv.listDeletingBefore(Number.MAX_SAFE_INTEGER)).toEqual([]);
			await quotaGone(`user:${plain.userId}`);
			await quotaGone(`fav:${plain.userId}`);
			expect(await refs.listFavorites(BigInt(plain.userId))).toEqual([]);
			expect(await refs.listScopePins(BigInt(plain.userId))).toEqual([]);
			expect(await c.services.kv.readRecentPlays(plain.userId, c.now())).toEqual([]);
			expect(await refs.getUserSettings(BigInt(plain.userId))).toMatchObject({legacyPins: [], volume: 100});
			expect(await c.services.kv.getUserRevision(plain.userId)).toEqual({epoch: '', revision: 0});
			c.services.setNow(row.retain_until!.getTime() + 1);
			await runSweepSoundboardObjects(new Date(row.retain_until!.getTime() + 1));
			expect(await repo.getSound(BigInt(x))).toBeNull();
			expect(await cdnObject(hash)).toBeNull();
		} finally {
			await c.harness.shutdown();
		}
	});

	it('deletes 100 sounds, repairs earlier work and tolerates an orphan index row', async () => {
		const c = await boot();
		try {
			const a = await createTestAccount(c.harness);
			const id = BigInt(a.userId);
			const early = await upload(a);
			c.services.setNow(c.start - 3 * DAY);
			expect((await routeDelete(a, early)).status).toBe(204);
			const earlyRow = (await repo.getSound(BigInt(early)))!;
			c.services.setNow(c.start);
			const deleting = await seedSound(id, 'deleting');
			const live: Array<TetatetSoundRow> = [];
			for (let i = 0; i < SOUNDBOARD_MAX_PERSONAL_SOUNDS - 2; i++) live.push(await seedSound(id));
			const orphan = await seedSound(id);
			await deleteOneOrMany(TetatetSound.deleteByPk({sound_id: orphan.sound_id}));
			c.harness.storageService.uploadObjectSpy.mockClear();
			c.services.evictions.length = 0;
			const result = await settle(deleteSoundboardAccountData(id));
			expect(result).toEqual({soundsDeleted: 98, alreadyDeleted: 2});
			expect(tombstoneWrites()).toBe(99);
			expect(c.services.evictions.flatMap((e) => e.sound_ids)).not.toContain(early);
			expect((await repo.getSound(BigInt(early)))!.retain_until).toEqual(earlyRow.retain_until);
			expect((await repo.getSound(deleting.sound_id))!.state).toBe('deleted');
			for (const row of live) expect((await repo.getSound(row.sound_id))!.state).toBe('deleted');
			expect(await c.services.kv.listDeletingBefore(Number.MAX_SAFE_INTEGER)).toEqual([]);
			await quotaGone(`user:${a.userId}`);
			expect((await deleteAccount(a)).status).toBe(200);
			expect(await isAnonymized(a)).toBe(true);
		} finally {
			await c.harness.shutdown();
		}
	}, 120_000);

	describe('evidence pin', () => {
		async function reportedSetup() {
			const c = await boot();
			const g = await setupGuildCall(c.harness);
			c.services.setNow(c.start);
			await c.services.kv.writeReceipts([g.members[1].userId], g.sound.id);
			c.harness.storageService.configure({shouldFailCopy: true});
			const response = await c.harness.requestJson({
				method: 'POST',
				path: `/tetatet/soundboard/sounds/${g.sound.id}/report`,
				headers: {authorization: g.members[1].token},
				body: reportSoundBody(),
			});
			expect(response.status).toBe(201);
			const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows[0];
			expect(row.evidence_state).toBe('pending');
			expect(row.pin_until.getTime()).toBe(c.start + 30 * DAY);
			c.services.setNow(c.start + 5 * DAY);
			expect((await deleteAccount(g.sender)).status).toBe(200);
			return {c, g, row};
		}

		it('keeps the object while the pin lasts and copies the clip later', async () => {
			const {c, g, row} = await reportedSetup();
			try {
				const sound = (await repo.getSound(BigInt(g.sound.id)))!;
				expect(sound.state).toBe('deleted');
				expect(sound.retain_until!.getTime()).toBe(c.start + 5 * DAY + 30 * DAY);
				const pins = await repo.listObjectRefs(row.hash);
				expect(pins.find((ref) => ref.sound_id === row.pin_id)).toMatchObject({retain_until: row.pin_until});
				expect(await new SoundboardReportRepository().getReportRow(row.pin_id)).toEqual(row);
				c.services.setNow(c.start + 29 * DAY);
				await runSweepSoundboardObjects(new Date(c.start + 29 * DAY));
				expect(await cdnObject(row.hash)).not.toBeNull();
				c.harness.storageService.configure({shouldFailCopy: false});
				expect(await copySoundReportEvidence(row, new Date(c.start + 10 * DAY))).toBe('copied');
				expect(
					await c.harness.storageService.getObjectMetadata(
						Config.s3.buckets.reports,
						soundboardReportEvidenceKey(row.report_id!, row.hash),
					),
				).not.toBeNull();
			} finally {
				await c.harness.shutdown();
			}
		});

		it('keeps the object for the pin alone and purges it once the pin ends', async () => {
			const {c, g, row} = await reportedSetup();
			try {
				await repo.deleteObjectRef(row.hash, BigInt(g.sound.id));
				c.services.setNow(c.start + 29 * DAY);
				await runSweepSoundboardObjects(new Date(c.start + 29 * DAY));
				expect(await cdnObject(row.hash)).not.toBeNull();
				const retain = (await repo.getSound(BigInt(g.sound.id)))!.retain_until!;
				c.services.setNow(retain.getTime() + 1);
				await runSweepSoundboardObjects(new Date(retain.getTime() + 1));
				expect(await repo.getSound(BigInt(g.sound.id))).toBeNull();
				expect(await cdnObject(row.hash)).toBeNull();
			} finally {
				await c.harness.shutdown();
			}
		});
	});

	it('fails the run while the sound lock is busy and finishes once it is free', async () => {
		const c = await boot();
		try {
			const a = await createTestAccount(c.harness);
			const x = await upload(a);
			const hold = deferred();
			const held = c.services.kv.withLock(soundLockKey(x), 30, () => hold.promise);
			const response = await deleteAccount(a);
			expect(response.status).not.toBe(200);
			expect((await repo.getSound(BigInt(x)))!.state).toBe('live');
			expect(waits.filter((ms) => ms === 100)).toHaveLength(119);
			await quotaGone(`user:${a.userId}`);
			expect(await isAnonymized(a)).toBe(false);
			expect((await getUserRepository().findUnique(createUserID(BigInt(a.userId))))!.deletionStartedAt).not.toBeNull();
			hold.resolve();
			await held;
			expect((await deleteAccount(a, false)).status).toBe(200);
			expect((await repo.getSound(BigInt(x)))!.state).toBe('deleted');
			expect(await isAnonymized(a)).toBe(true);
		} finally {
			await c.harness.shutdown();
		}
	});

	it('finishes when the lock is released inside the retry budget', async () => {
		const c = await boot();
		try {
			const a = await createTestAccount(c.harness);
			const x = await upload(a);
			const hold = deferred();
			const held = c.services.kv.withLock(soundLockKey(x), 30, () => hold.promise);
			timers.push({at: c.now() + 5000, fn: () => hold.resolve()});
			expect((await deleteAccount(a)).status).toBe(200);
			await held;
			expect((await repo.getSound(BigInt(x)))!.state).toBe('deleted');
		} finally {
			await c.harness.shutdown();
		}
	});

	it('fails a run, then completes on re-run without repeating finished sounds', async () => {
		const c = await boot();
		try {
			const a = await createTestAccount(c.harness);
			const [first, second, third] = [await upload(a), await upload(a), await upload(a)];
			const original = c.services.kv.markDeleting.bind(c.services.kv);
			let calls = 0;
			vi.spyOn(c.services.kv, 'markDeleting').mockImplementation(async (id, time) => {
				if (++calls === 2) throw new Error('injected');
				return original(id, time);
			});
			expect((await deleteAccount(a)).status).not.toBe(200);
			expect((await repo.getSound(BigInt(first)))!.state).toBe('deleted');
			expect((await repo.getSound(BigInt(second)))!.state).toBe('live');
			expect((await repo.getSound(BigInt(third)))!.state).toBe('deleted');
			expect(await isAnonymized(a)).toBe(false);
			const retain = [first, third].map(async (id) => (await repo.getSound(BigInt(id)))!.retain_until);
			vi.restoreAllMocks();
			installVirtualTimers();
			c.harness.storageService.uploadObjectSpy.mockClear();
			c.services.evictions.length = 0;
			expect((await deleteAccount(a, false)).status).toBe(200);
			expect((await repo.getSound(BigInt(second)))!.state).toBe('deleted');
			expect(
				[await repo.getSound(BigInt(first)), await repo.getSound(BigInt(third))].map((row) => row!.retain_until),
			).toEqual(await Promise.all(retain));
			expect(tombstoneWrites()).toBe(1);
			expect(c.services.evictions.flatMap((e) => e.sound_ids)).toEqual([second]);
			expect(await isAnonymized(a)).toBe(true);
		} finally {
			await c.harness.shutdown();
		}
	});

	it('is idempotent', async () => {
		const c = await boot();
		try {
			const a = await createTestAccount(c.harness);
			const x = await upload(a);
			const id = BigInt(a.userId);
			expect(await settle(deleteSoundboardAccountData(id))).toEqual({soundsDeleted: 1, alreadyDeleted: 0});
			const stored = (await repo.getSound(BigInt(x)))!;
			const update = vi.spyOn(SoundboardRepository.prototype, 'updateSound');
			const ref = vi.spyOn(SoundboardRepository.prototype, 'upsertObjectRef');
			const retention = vi.spyOn(SoundboardRepository.prototype, 'upsertRetention');
			c.harness.storageService.uploadObjectSpy.mockClear();
			c.services.evictions.length = 0;
			expect(await settle(deleteSoundboardAccountData(id))).toEqual({soundsDeleted: 0, alreadyDeleted: 1});
			expect(update).not.toHaveBeenCalled();
			expect(tombstoneWrites()).toBe(0);
			expect(c.services.evictions).toEqual([]);
			expect(ref.mock.calls.map((call) => call[0])).toEqual([
				{hash: stored.hash, sound_id: stored.sound_id, retain_until: stored.retain_until, pending_since: null},
			]);
			expect(retention.mock.calls.map((call) => call[0])).toEqual([
				{
					day: stored.retain_until!.toISOString().slice(0, 10),
					sound_id: stored.sound_id,
					hash: stored.hash,
					retain_until: stored.retain_until,
				},
			]);
		} finally {
			await c.harness.shutdown();
		}
	});

	it('fails the run while a sound is still deleting', async () => {
		const c = await boot();
		try {
			const a = await createTestAccount(c.harness);
			const x = await upload(a);
			setEvict(async () => {
				throw new Error('evict down');
			});
			expect((await deleteAccount(a)).status).not.toBe(200);
			expect((await repo.getSound(BigInt(x)))!.state).toBe('deleting');
			expect(await c.services.kv.listDeletingBefore(Number.MAX_SAFE_INTEGER)).toEqual([x]);
			expect(await isAnonymized(a)).toBe(false);
			setEvict(async () => {});
			expect((await deleteAccount(a, false)).status).toBe(200);
			expect((await repo.getSound(BigInt(x)))!.state).toBe('deleted');
			expect(await isAnonymized(a)).toBe(true);
		} finally {
			await c.harness.shutdown();
		}
	});

	it('deletes sounds of an account whose flag is off and keeps community sounds', async () => {
		const c = await boot();
		try {
			const {creator, guild} = await setupSoundboardGuild(c.harness);
			const community = (await (await uploadGuildSound(c.harness, creator.token, guild.id)).json()) as {id: string};
			const [one, two] = [await upload(creator), await upload(creator)];
			await c.services.resetFlag();
			expect((await deleteAccount(creator)).status).toBe(200);
			for (const id of [one, two]) expect((await repo.getSound(BigInt(id)))!.state).toBe('deleted');
			expect((await repo.getSound(BigInt(community.id)))!.state).toBe('live');
		} finally {
			await c.harness.shutdown();
		}
	});

	it('leaves no quota scope for reconcile after the drop', async () => {
		const c = await boot();
		try {
			const a = await createTestAccount(c.harness);
			await upload(a);
			const scope = `user:${a.userId}`;
			const version = await c.services.kv.getQuotaVersion(scope);
			expect((await deleteAccount(a)).status).toBe(200);
			await runReconcileSoundboardQuotas(new Date(c.now()));
			await quotaGone(scope);
			expect(await c.services.kv.reconcileQuota(scope, 0, version, c.now(), 1000)).toBe('changed');
			await quotaGone(scope);
		} finally {
			await c.harness.shutdown();
		}
	});

	it('repairs a partly deleted row on re-run', async () => {
		for (const failing of ['upsertRetention', 'clearDeleting', 'noRetention'] as const) {
			const c = await boot();
			try {
				const a = await createTestAccount(c.harness);
				const x = await upload(a);
				if (failing === 'noRetention') {
					await repo.updateSound({
						...(await repo.getSound(BigInt(x)))!,
						state: 'deleted',
						deleted_at: new Date(c.now() - DAY),
						retain_until: null,
					});
					expect((await deleteAccount(a)).status).not.toBe(200);
					continue;
				}
				const spy =
					failing === 'upsertRetention'
						? vi.spyOn(SoundboardRepository.prototype, 'upsertRetention').mockRejectedValueOnce(new Error('injected'))
						: vi.spyOn(c.services.kv, 'clearDeleting').mockRejectedValueOnce(new Error('injected'));
				expect((await deleteAccount(a)).status).not.toBe(200);
				spy.mockRestore();
				const row = (await repo.getSound(BigInt(x)))!;
				expect(row.state).toBe('deleted');
				expect(await c.services.kv.listDeletingBefore(Number.MAX_SAFE_INTEGER)).toEqual([x]);
				if (failing === 'upsertRetention')
					expect(await repo.listRetention(row.retain_until!.toISOString().slice(0, 10))).toEqual([]);
				c.harness.storageService.uploadObjectSpy.mockClear();
				c.services.evictions.length = 0;
				expect((await deleteAccount(a, false)).status).toBe(200);
				expect((await repo.getSound(BigInt(x)))!.retain_until).toEqual(row.retain_until);
				expect(await repo.listRetention(row.retain_until!.toISOString().slice(0, 10))).toHaveLength(1);
				expect(await c.services.kv.listDeletingBefore(Number.MAX_SAFE_INTEGER)).toEqual([]);
				expect(tombstoneWrites()).toBe(0);
				expect(c.services.evictions).toEqual([]);
			} finally {
				await c.harness.shutdown();
			}
		}
	}, 60_000);

	describe('late writes', () => {
		async function pauseUpload(point: 'insert' | 'reserve' | 'storage') {
			const reached = deferred();
			const release = deferred();
			const pause = async () => {
				reached.resolve();
				await release.promise;
			};
			if (point === 'insert') {
				const original = SoundboardRepository.prototype.upsertObjectRef;
				let calls = 0;
				vi.spyOn(SoundboardRepository.prototype, 'upsertObjectRef').mockImplementation(async function (
					this: SoundboardRepository,
					row,
				) {
					if (row.pending_since === null && row.retain_until === null && ++calls === 1) await pause();
					return original.call(this, row);
				});
			} else if (point === 'reserve') {
				const original = ctx.services.kv.reserveQuota.bind(ctx.services.kv);
				let calls = 0;
				vi.spyOn(ctx.services.kv, 'reserveQuota').mockImplementation(async (...args) => {
					if (++calls === 1) await pause();
					return original(...args);
				});
			} else {
				const original = ctx.harness.storageService.uploadObject.bind(ctx.harness.storageService);
				vi.spyOn(ctx.harness.storageService, 'uploadObject').mockImplementation(async (params) => {
					await pause();
					return original(params);
				});
			}
			return {reached, release};
		}

		it('cleans up an upload that is paused after insert', async () => {
			const c = await boot();
			try {
				const a = await createTestAccount(c.harness);
				const pause = await pauseUpload('insert');
				const late = track(uploadRaw(a));
				await pause.reached.promise;
				expect((await deleteAccount(a)).status).toBe(200);
				pause.release.resolve();
				const response = await settle(late.promise);
				expect(response.status).toBe(404);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
				await expectLateEndState(a);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('cleans up an upload that is paused before its quota reservation', async () => {
			const c = await boot();
			try {
				const a = await createTestAccount(c.harness);
				const pause = await pauseUpload('reserve');
				const late = track(uploadRaw(a));
				await pause.reached.promise;
				expect((await deleteAccount(a)).status).toBe(200);
				pause.release.resolve();
				const response = await settle(late.promise);
				expect(response.status).toBe(404);
				await expectLateEndState(a);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('cleans up an upload that seeds the quota between the drop commands', async () => {
			const c = await boot();
			try {
				const a = await createTestAccount(c.harness);
				const pause = await pauseUpload('reserve');
				const late = track(uploadRaw(a));
				await pause.reached.promise;
				const gapReached = deferred();
				const gapRelease = deferred();
				let first = true;
				c.services.kv.dropQuotaScopeGap = async () => {
					if (!first) return;
					first = false;
					gapReached.resolve();
					await gapRelease.promise;
				};
				const deletion = track(startDeletion(a));
				await gapReached.promise;
				pause.release.resolve();
				await until(async () => (await repo.listByOwner('user', BigInt(a.userId))).length === 1, 'late sound row');
				gapRelease.resolve();
				const response = await settle(late.promise);
				expect(response.status).toBe(404);
				expect((await settle(deletion.promise)).status).toBe(200);
				await expectLateEndState(a);
			} finally {
				await c.harness.shutdown();
			}
		});

		async function expectLateEndState(a: TestAccount) {
			const rows = await repo.listByOwner('user', BigInt(a.userId));
			expect(rows).toHaveLength(1);
			const sound = (await repo.getSound(rows[0].sound_id))!;
			expect(sound.state).toBe('deleted');
			expect(await tombstone(sound.sound_id)).not.toBeNull();
			const refsNow = await repo.listObjectRefs(sound.hash);
			expect(refsNow).toEqual([
				{hash: sound.hash, sound_id: sound.sound_id, retain_until: sound.retain_until, pending_since: null},
			]);
			expect(await repo.listRetention(sound.retain_until!.toISOString().slice(0, 10))).toHaveLength(1);
			expect(await ctx.services.kv.listDeletingBefore(Number.MAX_SAFE_INTEGER)).toEqual([]);
			await quotaGone(`user:${a.userId}`);
		}

		it('drops the state of a favorite written during the deletion', async () => {
			const c = await boot();
			try {
				const {creator, plain, guild} = await setupSoundboardGuild(c.harness);
				const community = (await (await uploadGuildSound(c.harness, creator.token, guild.id)).json()) as {id: string};
				const reached = deferred();
				const release = deferred();
				const original = SoundboardReferenceRepository.prototype.insertFavorite;
				vi.spyOn(SoundboardReferenceRepository.prototype, 'insertFavorite').mockImplementation(async function (
					this: SoundboardReferenceRepository,
					row,
				) {
					await original.call(this, row);
					reached.resolve();
					await release.promise;
				});
				const write = track(
					c.harness.requestJson({
						method: 'PUT',
						path: `/tetatet/soundboard/@me/favorites/${community.id}`,
						headers: {authorization: plain.token},
					}),
				);
				await reached.promise;
				expect((await deleteAccount(plain)).status).toBe(200);
				release.resolve();
				await settle(write.promise);
				expect(await refs.listFavorites(BigInt(plain.userId))).toEqual([]);
				await quotaGone(`fav:${plain.userId}`);
				expect(await c.services.kv.getUserRevision(plain.userId)).toEqual({epoch: '', revision: 0});
			} finally {
				await c.harness.shutdown();
			}
		});

		it('acks a queued state job without a publish', async () => {
			const c = await boot();
			try {
				const gateway = new CallGateway();
				setInjectedGatewayService(gateway);
				const dispatch = vi.spyOn(gateway, 'dispatchPresence');
				const a = await createTestAccount(c.harness);
				expect((await deleteAccount(a)).status).toBe(200);
				await settle(publishSoundboardUserState({user_id: a.userId}, {} as never) as Promise<unknown>);
				expect(dispatch).not.toHaveBeenCalled();
				expect(await c.services.kv.getUserRevision(a.userId)).toEqual({epoch: '', revision: 0});
			} finally {
				await c.harness.shutdown();
			}
		});

		it('refuses writes once the deletion has started and after the fence expires', async () => {
			const c = await boot();
			try {
				const {creator, plain, guild} = await setupSoundboardGuild(c.harness);
				const community = (await (await uploadGuildSound(c.harness, creator.token, guild.id)).json()) as {id: string};
				const reached = deferred();
				const release = deferred();
				vi.spyOn(FavoriteMemeRepository.prototype, 'deleteAllByUserId').mockImplementation(async () => {
					reached.resolve();
					await release.promise;
				});
				const reserve = vi.spyOn(c.services.kv, 'reserveQuota');
				const seed = vi.spyOn(c.services.kv, 'seedQuota');
				const scopes = await c.services.kv.listQuotaScopes();
				const staleUser = (await getUserRepository().findUnique(createUserID(BigInt(plain.userId))))!;
				const deletion = track(startDeletion(plain));
				await reached.promise;
				const disabled = {code: 'SOUNDBOARD_DISABLED', status: 404};
				await expect(uploadSound({user: staleUser, ipKey: null, name: 'late', base64: wav()})).rejects.toMatchObject(
					disabled,
				);
				await expect(addFavorite({user: staleUser, ipKey: null, soundId: BigInt(community.id)})).rejects.toMatchObject(
					disabled,
				);
				expect(reserve).not.toHaveBeenCalled();
				expect(seed).not.toHaveBeenCalled();
				expect(await repo.listByOwner('user', BigInt(plain.userId))).toEqual([]);
				expect(await refs.listFavorites(BigInt(plain.userId))).toEqual([]);
				expect(await c.services.kv.listQuotaScopes()).toEqual(scopes);
				release.resolve();
				expect((await settle(deletion.promise)).status).toBe(200);

				const b = await createTestAccount(c.harness);
				const pause = await pauseUpload('storage');
				const warn = vi.spyOn(sharedTestLogger, 'warn');
				const commit = vi.spyOn(c.services.kv, 'commitQuota');
				const releaseQuota = vi.spyOn(c.services.kv, 'releaseQuota');
				const stale = track(uploadRaw(b));
				await pause.reached.promise;
				c.services.setNow(c.now() + 600_001);
				pause.release.resolve();
				const response = await stale.promise;
				expect(response.status).toBe(503);
				expect(await repo.listByOwner('user', BigInt(b.userId))).toEqual([]);
				expect(commit).not.toHaveBeenCalled();
				expect(releaseQuota).not.toHaveBeenCalled();
				expect(
					(warn.mock.calls as Array<Array<unknown>>).filter((call) =>
						String(call[1]).includes('quota cleanup skipped'),
					),
				).toHaveLength(1);
				const hashes = c.harness.storageService.uploadObjectSpy.mock.calls.map(
					(call: Array<{key: string}>) => call[0].key,
				);
				expect(hashes.length).toBeGreaterThan(0);
				c.services.setNow(c.now() + 1_500_000);
				await runReconcileSoundboardQuotas(new Date(c.now()));
				expect(await c.services.kv.getQuota(`user:${b.userId}`)).toBe(0);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('lets the settle pass finish a failed late cleanup', async () => {
			const c = await boot();
			try {
				const logs = sweepLog();
				const errors = vi.spyOn(sharedTestLogger, 'error');
				const a = await createTestAccount(c.harness);
				const pause = await pauseUpload('storage');
				const late = track(uploadRaw(a));
				await pause.reached.promise;
				const closedAt = c.now();
				expect((await deleteAccount(a)).status).toBe(200);
				const original = c.services.kv.markDeleting.bind(c.services.kv);
				const fail = vi.spyOn(c.services.kv, 'markDeleting').mockRejectedValue(new Error('injected'));
				pause.release.resolve();
				const response = await settle(late.promise);
				expect(response.status).toBe(404);
				const [row] = await repo.listByOwner('user', BigInt(a.userId));
				expect((await repo.getSound(row.sound_id))!.state).toBe('live');
				expect(
					(errors.mock.calls as Array<Array<unknown>>).filter(
						(call) => call[1] === 'Soundboard late account cleanup failed',
					),
				).toHaveLength(1);
				const settleRowNow = (await settleRow(a.userId))!;
				expect(settleRowNow.settle_after.getTime()).toBe(closedAt + 3_600_000);
				fail.mockRestore();
				vi.spyOn(c.services.kv, 'markDeleting').mockImplementation(original);
				c.services.setNow(closedAt + 1_800_000);
				await settle(runSweepSoundboardObjects(new Date(c.now())));
				expect((await repo.getSound(row.sound_id))!.state).toBe('deleted');
				expect(await settleRow(a.userId)).not.toBeNull();
				expect(logs().at(-1)).toMatchObject({accountsPending: 1, accountsSettled: 0});
			} finally {
				await c.harness.shutdown();
			}
		});

		it('retries a failing settle row every night and drops it after a clean run', async () => {
			const c = await boot();
			try {
				const logs = sweepLog();
				const a = await createTestAccount(c.harness);
				const pause = await pauseUpload('storage');
				const late = track(uploadRaw(a));
				await pause.reached.promise;
				const closedAt = c.now();
				expect((await deleteAccount(a)).status).toBe(200);
				const spy = vi.spyOn(c.services.kv, 'markDeleting').mockRejectedValue(new Error('injected'));
				pause.release.resolve();
				await settle(late.promise);
				const [row] = await repo.listByOwner('user', BigInt(a.userId));
				const at = closedAt + 3_600_001;
				c.services.setNow(at);
				await settle(runSweepSoundboardObjects(new Date(at)));
				expect(logs().at(-1)).toMatchObject({accountSettleErrors: 1, accountsSettled: 0});
				expect(await settleRow(a.userId)).toMatchObject({attempts: 1});
				expect((await settleRow(a.userId))!.last_error).toContain('unfinished');
				expect((await repo.getSound(row.sound_id))!.state).toBe('live');
				spy.mockRestore();
				c.services.setNow(at + DAY);
				await settle(runSweepSoundboardObjects(new Date(at + DAY)));
				expect(logs().at(-1)).toMatchObject({accountsSettled: 1, accountSettleErrors: 0});
				expect(await settleRow(a.userId)).toBeNull();
				const done = (await repo.getSound(row.sound_id))!;
				expect(done.state).toBe('deleted');
				expect(await tombstone(done.sound_id)).not.toBeNull();
				expect(await repo.listRetention(done.retain_until!.toISOString().slice(0, 10))).toHaveLength(1);
				await quotaGone(`user:${a.userId}`);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('lets the settle pass finish when the late check never ran', async () => {
			const c = await boot();
			try {
				const logs = sweepLog();
				const a = await createTestAccount(c.harness);
				const none = await createTestAccount(c.harness);
				const pause = await pauseUpload('storage');
				vi.spyOn(accountDeletion, 'settleIfAccountClosed').mockResolvedValue(false);
				const late = track(uploadRaw(a));
				await pause.reached.promise;
				const closedAt = c.now();
				expect((await deleteAccount(a)).status).toBe(200);
				expect((await deleteAccount(none)).status).toBe(200);
				pause.release.resolve();
				expect((await settle(late.promise)).status).toBe(201);
				const sound = (await repo.listByOwner('user', BigInt(a.userId)))[0];
				expect((await repo.getSound(sound.sound_id))!.state).toBe('live');
				const at = closedAt + 3_600_001;
				c.services.setNow(at);
				const writes = vi.spyOn(SoundboardRepository.prototype, 'updateSound');
				await settle(runSweepSoundboardObjects(new Date(at)));
				expect(logs().at(-1)).toMatchObject({accountsSettled: 2, accountSettleErrors: 0});
				expect(writes).toHaveBeenCalledTimes(2);
				expect((await repo.getSound(sound.sound_id))!.state).toBe('deleted');
				expect(await settleRow(a.userId)).toBeNull();
				expect(await settleRow(none.userId)).toBeNull();
				await quotaGone(`user:${a.userId}`);
			} finally {
				await c.harness.shutdown();
			}
		});
	});

	it('reports a sound after its account was deleted', async () => {
		const c = await boot();
		try {
			const g = await setupGuildCall(c.harness);
			const [b, listener] = [g.members[1], g.members[2]];
			await c.services.kv.writeReceipts([b.userId, listener.userId], g.sound.id);
			expect((await deleteAccount(g.sender)).status).toBe(200);
			const response = await c.harness.requestJson({
				method: 'POST',
				path: `/tetatet/soundboard/sounds/${g.sound.id}/report`,
				headers: {authorization: listener.token},
				body: reportSoundBody(),
			});
			expect(response.status).toBe(201);
			const row = (await new SoundboardReportRepository().listReportRowsPage(null)).rows[0];
			expect(row).toMatchObject({evidence_state: 'copied', reported_user_id: BigInt(g.sender.userId)});
			expect(
				await c.harness.storageService.getObjectMetadata(
					Config.s3.buckets.reports,
					soundboardReportEvidenceKey(row.report_id!, row.hash),
				),
			).not.toBeNull();
		} finally {
			await c.harness.shutdown();
		}
	});

	describe('play against deletion', () => {
		class DeliveryGateway extends CallGateway {
			queue: Array<{userId: string; data: {issued_at: number; sound: {hash: string}}}> = [];
			barrier: Promise<void> | null = null;
			override async getVoiceStatesForChannel(params: Parameters<CallGateway['getVoiceStatesForChannel']>[0]) {
				if (this.barrier) await this.barrier;
				return super.getVoiceStatesForChannel(params);
			}
			override async dispatchPresence(params: Parameters<CallGateway['dispatchPresence']>[0]) {
				if (params.event !== 'SOUNDBOARD_SOUND_PLAY') return;
				const entry = {userId: String(params.userId), data: params.data as {issued_at: number; sound: {hash: string}}};
				this.events.push(entry);
				this.queue.push(entry);
				if (this.hanging.has(entry.userId)) await new Promise(() => {});
			}
		}

		class Listener {
			hashes = new Set<string>();
			count = 0;
			receive(data: {issued_at: number; sound: {hash: string}}, nowMs: number) {
				if (nowMs - data.issued_at > SOUNDBOARD_PLAY_MAX_AGE_MS) return;
				this.hashes.add(data.sound.hash);
				this.count++;
			}
		}

		async function dmSetup() {
			const c = await boot();
			const [a, b, other] = await Promise.all([
				createTestAccount(c.harness),
				createTestAccount(c.harness),
				createTestAccount(c.harness),
			]);
			await createFriendship(c.harness, a, b);
			await createFriendship(c.harness, a, other);
			const dm = await createGroupDmChannel(c.harness, a.token, [b.userId, other.userId]);
			const gateway = new DeliveryGateway();
			const entry = (account: TestAccount, i: number) => ({
				userId: account.userId,
				connectionId: `${'abc'[i]}-1`,
				channelId: dm.id,
			});
			gateway.roster = [entry(a, 0), entry(b, 1)];
			setInjectedGatewayService(gateway);
			const x = await upload(a);
			const listener = new Listener();
			const play = (id: string, soundId = x) =>
				c.harness.requestJson({
					method: 'POST',
					path: `/tetatet/soundboard/channels/${dm.id}/plays`,
					headers: {authorization: a.token},
					body: {sound_id: soundId, connection_id: 'a-1', play_id: id},
				});
			const deliver = () => {
				for (const event of gateway.queue.splice(0))
					if (event.userId === b.userId) listener.receive(event.data, c.now());
			};
			expect((await play('play-00000000000001')).status).toBe(200);
			deliver();
			expect(listener.count).toBe(1);
			return {c, a, b, other, gateway, listener, play, deliver, x, entry};
		}

		it('drops a play whose sound read happens after the deletion', async () => {
			const {c, a, other, gateway, listener, play, deliver, x, entry} = await dmSetup();
			try {
				gateway.roster.push(entry(other, 2));
				const gate = deferred();
				gateway.barrier = gate.promise;
				const second = track(play('play-00000000000002'));
				await realSleep(50);
				expect((await deleteAccount(a)).status).toBe(200);
				const before = gateway.events.length;
				gate.resolve();
				const response = await second.promise;
				expect(response.status).toBe(403);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_SOUND_NOT_PLAYABLE'});
				expect(gateway.events).toHaveLength(before);
				expect(await c.services.kv.hasReceipt(other.userId, x)).toBe(false);
				expect(await c.services.kv.claimPlay(a.userId, 'play-00000000000002')).toEqual({state: 'claimed'});
				deliver();
				expect(listener.count).toBe(1);
			} finally {
				await c.harness.shutdown();
			}
		});

		async function racingPlay(setup: Awaited<ReturnType<typeof dmSetup>>, resumeAt: number) {
			const {c, a, gateway, play} = setup;
			const reached = deferred();
			const gate = deferred();
			const original = c.services.kv.checkMemberWindow.bind(c.services.kv);
			vi.spyOn(c.services.kv, 'checkMemberWindow').mockImplementationOnce(async (...args) => {
				reached.resolve();
				await gate.promise;
				return original(...args);
			});
			const readAt = c.now();
			const racing = track(play('play-00000000000002'));
			await reached.promise;
			const deletion = track(startDeletion(a));
			await until(
				async () => ['deleting', 'deleted'].includes((await repo.getSound(BigInt(setup.x)))!.state),
				'deleting write',
			);
			await until(() => timers.some((timer) => timer.at === readAt + QUIET_MS), 'quiet wait');
			expect(deletion.isDone()).toBe(false);
			await advanceTo(readAt + resumeAt);
			const eventsBefore = gateway.events.length;
			gate.resolve();
			return {racing, deletion, readAt, eventsBefore};
		}

		it('accepts a play that issues inside the deadline and drops its late event', async () => {
			const setup = await dmSetup();
			const {c, gateway, listener, deliver} = setup;
			try {
				const {racing, deletion, readAt, eventsBefore} = await racingPlay(setup, PLAY_ISSUE_DEADLINE_MS - 1);
				const response = await racing.promise;
				expect(response.status).toBe(200);
				expect(gateway.events.length).toBeGreaterThan(eventsBefore);
				await advanceTo(readAt + QUIET_MS - 1);
				expect(deletion.isDone()).toBe(false);
				await advanceTo(readAt + QUIET_MS);
				expect((await deletion.promise).status).toBe(200);
				expect(c.now()).toBe(readAt + QUIET_MS);
				deliver();
				expect(listener.count).toBe(1);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('refuses a play that issues after the deadline', async () => {
			const setup = await dmSetup();
			const {c, a, other, gateway, entry, x} = setup;
			try {
				gateway.roster.push(entry(other, 2));
				const {racing, deletion, readAt, eventsBefore} = await racingPlay(setup, PLAY_ISSUE_DEADLINE_MS + 1);
				const response = await racing.promise;
				expect(response.status).toBe(503);
				expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE'});
				expect(gateway.events).toHaveLength(eventsBefore);
				expect(await c.services.kv.hasReceipt(other.userId, x)).toBe(false);
				expect(await c.services.kv.claimPlay(a.userId, 'play-00000000000002')).toEqual({state: 'claimed'});
				await advanceTo(readAt + QUIET_MS);
				expect((await deletion.promise).status).toBe(200);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('does not wait for a hanging dispatch and drops its event', async () => {
			const {c, a, b, gateway, listener, play, deliver} = await dmSetup();
			try {
				gateway.hanging.add(b.userId);
				const issued = c.now();
				expect((await play('play-00000000000002')).status).toBe(200);
				const deletion = track(startDeletion(a));
				await until(() => timers.some((timer) => timer.at === issued + QUIET_MS), 'quiet wait');
				await advanceTo(issued + QUIET_MS);
				expect((await deletion.promise).status).toBe(200);
				deliver();
				expect(listener.count).toBe(1);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('waits again after a recent partial run and not after an old deletion', async () => {
			const c = await boot();
			try {
				const a = await createTestAccount(c.harness);
				const x = await upload(a);
				const spy = vi
					.spyOn(SoundboardRepository.prototype, 'upsertRetention')
					.mockRejectedValueOnce(new Error('injected'));
				expect((await deleteAccount(a)).status).not.toBe(200);
				spy.mockRestore();
				waits.length = 0;
				c.services.setNow(c.now() + 1000);
				const rerunAt = c.now();
				const rerun = track(startDeletion(a, false));
				await until(() => waits.includes(QUIET_MS), 'quiet wait on re-run');
				expect(timers[0].at).toBe(rerunAt + QUIET_MS);
				await advanceTo(rerunAt + QUIET_MS);
				expect((await rerun.promise).status).toBe(200);
				expect((await repo.getSound(BigInt(x)))!.state).toBe('deleted');

				const old = await createTestAccount(c.harness);
				const oldSound = await upload(old);
				c.services.setNow(c.now() - 3 * DAY);
				expect((await routeDelete(old, oldSound)).status).toBe(204);
				c.services.setNow(c.now() + 3 * DAY);
				waits.length = 0;
				const clock = c.now();
				expect((await startDeletion(old)).status).toBe(200);
				expect(waits.filter((ms) => ms >= 1000)).toEqual([]);
				expect(c.now()).toBe(clock);
			} finally {
				await c.harness.shutdown();
			}
		});

		it('takes no sound lock on the play path', async () => {
			const {c, a, play} = await dmSetup();
			try {
				const locks: Array<string> = [];
				const original = c.services.kv.withLock.bind(c.services.kv);
				vi.spyOn(c.services.kv, 'withLock').mockImplementation((async (
					key: string,
					ttl: number,
					fn: () => Promise<unknown>,
				) => {
					locks.push(key);
					return original(key, ttl, fn);
				}) as never);
				const y = await upload(a);
				locks.length = 0;
				expect((await play('play-00000000000003', y)).status).toBe(200);
				expect(locks.filter((key) => key.startsWith('sb:sound:'))).toEqual([]);
				const rename = await c.harness.requestJson({
					method: 'PATCH',
					path: `/tetatet/soundboard/@me/sounds/${y}`,
					headers: {authorization: a.token},
					body: {name: 'renamed'},
				});
				expect(rename.status).toBe(200);
				expect((await routeDelete(a, y)).status).toBe(204);
			} finally {
				await c.harness.shutdown();
			}
		});
	});
});
