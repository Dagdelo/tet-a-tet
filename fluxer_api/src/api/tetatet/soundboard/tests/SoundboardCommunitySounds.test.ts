// SPDX-License-Identifier: AGPL-3.0-or-later
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, describe, expect, it} from 'vitest';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {setupSoundboardGuild, uploadGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

describe('community sounds', () => {
	afterEach(() => resetSoundboardTestServices());
	it('enforces permissions, updates defaults and deletes once', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner, creator, manager, plain, outsider} = await setupSoundboardGuild(harness);
			const root = `/tetatet/soundboard/guilds/${guild.id}/sounds`;
			expect((await harness.requestJson({path: root, headers: {authorization: outsider.token}})).status).toBe(404);
			expect((await uploadGuildSound(harness, plain.token, guild.id)).status).toBe(403);
			const response = await uploadGuildSound(harness, creator.token, guild.id);
			expect(response.status).toBe(201);
			const sound = (await response.json()) as {
				id: string;
				owner_kind: string;
				owner_id: string;
				creator_id: string;
				url: string;
			};
			expect(sound).toMatchObject({owner_kind: 'guild', owner_id: guild.id, creator_id: creator.userId});
			expect(sound.url).toContain(`u=${creator.userId}`);
			expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(1);
			const path = `${root}/${sound.id}`;
			const patch = (token: string, body: object) =>
				harness.requestJson({path, method: 'PATCH', headers: {authorization: token}, body});
			for (const token of [creator.token, manager.token]) {
				const result = await patch(token, {is_default: true});
				expect(result.status).toBe(200);
				expect(await result.json()).toMatchObject({is_default: false});
			}
			expect((await new SoundboardRepository().getSound(BigInt(sound.id)))?.is_default).toBe(false);
			const {listAuditEntries} = await import('../testing/SoundboardGuildFixtures');
			const audit = await listAuditEntries(harness, owner.token, guild.id, 231);
			expect(((await audit.json()) as {audit_log_entries: Array<unknown>}).audit_log_entries).toHaveLength(0);
			expect((await patch(manager.token, {name: 'new', is_default: true})).status).toBe(200);
			expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
			expect((await patch(manager.token, {is_default: true})).status).toBe(200);
			expect(
				(await harness.requestJson({path, method: 'DELETE', headers: {authorization: creator.token}})).status,
			).toBe(204);
			expect(
				(await harness.requestJson({path, method: 'DELETE', headers: {authorization: creator.token}})).status,
			).toBe(204);
			expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(0);
			expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
			expect(deps.evictions).toHaveLength(1);
		} finally {
			await harness.shutdown();
		}
	});
});

it('purges every sound and retries a failed sound without repeating completed evictions', async () => {
	const {createGuildID} = await import('@app/api/BrandedTypes');
	const {SoundboardGuildPurgeError} = await import('../SoundboardGuildSoundService');
	const {recordGuildDeletions, processRecordedGuildDeletions} = await import(
		'@app/api/guild/tests/GuildDeletionTestUtils'
	);
	const {getGuildRepository} = await import('@app/api/middleware/ServiceSingletons');
	const {vi} = await import('vitest');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, owner} = await setupSoundboardGuild(harness);
		const sounds: Array<{id: string}> = [];
		for (let i = 0; i < 3; i++) {
			const response = await uploadGuildSound(harness, owner.token, guild.id);
			expect(response.status).toBe(201);
			sounds.push((await response.json()) as {id: string});
		}
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/guilds/${guild.id}/sounds/${sounds[1].id}`,
					method: 'PATCH',
					headers: {authorization: owner.token},
					body: {is_default: true},
				})
			).status,
		).toBe(200);
		const original = SoundboardRepository.prototype.updateSound;
		let failed = false;
		const spy = vi.spyOn(SoundboardRepository.prototype, 'updateSound').mockImplementation(async (row) => {
			if (row.sound_id === BigInt(sounds[1].id) && row.state === 'deleting' && !failed) {
				failed = true;
				throw new Error('transient');
			}
			return original.call(new SoundboardRepository(), row);
		});
		const guildId = createGuildID(BigInt(guild.id));
		const worker = recordGuildDeletions();
		expect(
			(
				await harness.requestJson({
					path: `/guilds/${guild.id}/delete`,
					method: 'POST',
					headers: {authorization: owner.token},
					body: {password: owner.password},
				})
			).status,
		).toBe(204);
		await expect(processRecordedGuildDeletions(worker)).rejects.toBeInstanceOf(SoundboardGuildPurgeError);
		expect(await getGuildRepository().findUnique(guildId)).not.toBeNull();
		const repo = new SoundboardRepository();
		expect((await repo.getSound(BigInt(sounds[0].id)))?.state).toBe('deleted');
		expect((await repo.getSound(BigInt(sounds[1].id)))?.state).toBe('live');
		expect((await repo.getSound(BigInt(sounds[2].id)))?.state).toBe('deleted');
		spy.mockRestore();
		await processRecordedGuildDeletions(worker);
		expect(await getGuildRepository().findUnique(guildId)).toBeNull();
		expect(deps.evictions).toHaveLength(3);
		expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(0);
		expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
	} finally {
		vi.restoreAllMocks();
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it('reserves community and default slots atomically under parallel requests', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, creator, manager} = await setupSoundboardGuild(harness);
		const uploads = await Promise.all(
			Array.from({length: 101}, () => uploadGuildSound(harness, creator.token, guild.id)),
		);
		expect(uploads.filter((response) => response.status === 201)).toHaveLength(100);
		expect(uploads.filter((response) => response.status === 400)).toHaveLength(1);
		const sounds = await Promise.all(
			uploads
				.filter((response) => response.status === 201)
				.slice(0, 17)
				.map((response) => response.json() as Promise<{id: string}>),
		);
		const repo = new SoundboardRepository();
		for (const sound of sounds) {
			const row = (await repo.getSound(BigInt(sound.id)))!;
			await repo.updateSound({...row, is_default: true});
		}
		const patch = (id: string, is_default: boolean) =>
			harness.requestJson({
				path: `/tetatet/soundboard/guilds/${guild.id}/sounds/${id}`,
				method: 'PATCH',
				headers: {authorization: manager.token},
				body: {is_default},
			});
		const updates = await Promise.all(sounds.map((sound) => patch(sound.id, true)));
		expect(updates.filter((response) => response.status === 200)).toHaveLength(17);
		for (const response of updates) expect(await response.json()).toMatchObject({is_default: false});
		for (const sound of sounds) expect((await repo.getSound(BigInt(sound.id)))?.is_default).toBe(true);
		expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(100);
		expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
		const removed = sounds[16];
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/guilds/${guild.id}/sounds/${removed.id}`,
					method: 'DELETE',
					headers: {authorization: creator.token},
				})
			).status,
		).toBe(204);
		expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(99);
		expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
	} finally {
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it('records create, change and delete with their audit details', async () => {
	const {listAuditEntries} = await import('../testing/SoundboardGuildFixtures');
	const {AuditLogActionType} = await import('@fluxer/constants/src/AuditLogActionType');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const {guild, owner, creator, manager} = await setupSoundboardGuild(harness);
		const uploaded = await uploadGuildSound(harness, creator.token, guild.id);
		const sound = (await uploaded.json()) as {id: string};
		const path = `/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`;
		expect(
			(
				await harness.requestJson({
					path,
					method: 'PATCH',
					headers: {authorization: manager.token},
					body: {name: 'changed', is_default: true},
				})
			).status,
		).toBe(200);
		expect(
			(
				await harness.requestJson({
					path,
					method: 'PATCH',
					headers: {authorization: manager.token},
					body: {name: 'changed', is_default: true},
				})
			).status,
		).toBe(200);
		expect(
			(
				await harness.requestJson({
					path,
					method: 'DELETE',
					headers: {authorization: manager.token, 'x-audit-log-reason': 'cleanup'},
				})
			).status,
		).toBe(204);
		for (const [action, keys] of [
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_CREATE, ['name', 'emoji', 'creator_id', 'duration_ms']],
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_UPDATE, ['name']],
			[AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE, ['name', 'emoji', 'creator_id']],
		] as const) {
			const response = await listAuditEntries(harness, owner.token, guild.id, action);
			expect(response.status).toBe(200);
			const result = (await response.json()) as {
				audit_log_entries: Array<{target_id: string; changes: Array<{key: string}>; reason?: string}>;
				users: Array<{id: string}>;
			};
			const entries = result.audit_log_entries.filter((entry) => entry.target_id === sound.id);
			expect(entries).toHaveLength(1);
			expect(entries[0].changes.map((change) => change.key).sort()).toEqual([...keys].sort());
			if (action === AuditLogActionType.TETATET_SOUNDBOARD_SOUND_DELETE) {
				expect(entries[0].reason).toBe('cleanup');
				expect(result.users.some((user) => user.id === creator.userId)).toBe(true);
			}
		}
	} finally {
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it('rejects locked edits and releases a default reservation on write failure', async () => {
	const {vi} = await import('vitest');
	const {soundLockKey} = await import('../SoundboardKeys');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, owner, manager} = await setupSoundboardGuild(harness);
		const response = await uploadGuildSound(harness, owner.token, guild.id);
		const sound = (await response.json()) as {id: string};
		const path = `/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`;
		const headers = {authorization: manager.token};
		await deps.kv.withLock(soundLockKey(sound.id), 30, async () => {
			expect((await harness.requestJson({path, method: 'PATCH', headers, body: {is_default: true}})).status).toBe(409);
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(409);
		});
		vi.spyOn(SoundboardRepository.prototype, 'updateSound').mockRejectedValueOnce(new Error('write failed'));
		expect(
			(await harness.requestJson({path, method: 'PATCH', headers, body: {name: 'changed', is_default: true}})).status,
		).toBe(500);
		expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
		expect((await harness.requestJson({path, method: 'PATCH', headers, body: {is_default: true}})).status).toBe(200);
	} finally {
		vi.restoreAllMocks();
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it('hides unavailable guilds and checks the flag before all guild routes', async () => {
	const {createGuildID} = await import('@app/api/BrandedTypes');
	const {getGuildRepository} = await import('@app/api/middleware/ServiceSingletons');
	const {GuildFeatures} = await import('@fluxer/constants/src/GuildConstants');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, plain} = await setupSoundboardGuild(harness);
		const root = `/tetatet/soundboard/guilds/${guild.id}/sounds`;
		await getGuildRepository().upsertPartial(createGuildID(BigInt(guild.id)), {
			features: new Set([GuildFeatures.UNAVAILABLE_FOR_EVERYONE]),
		});
		const response = await harness.requestJson({path: root, headers: {authorization: plain.token}});
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_GUILD'});
		await deps.resetFlag();
		for (const [method, path, body] of [
			['GET', root, undefined],
			['POST', root, {}],
			['PATCH', `${root}/123`, {}],
			['DELETE', `${root}/123`, undefined],
		] as const) {
			const disabled = await harness.requestJson({method, path, body, headers: {authorization: plain.token}});
			expect(disabled.status).toBe(404);
			expect(await disabled.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
		}
	} finally {
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it('binds minted URLs to the caller and maps gateway failures to unavailable', async () => {
	const {Config} = await import('@app/api/Config');
	const {getGatewayService} = await import('@app/api/middleware/ServiceRegistry');
	const {verifySoundboardUrl} = await import('../SoundboardUrlSigner');
	const {vi} = await import('vitest');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, creator, plain} = await setupSoundboardGuild(harness);
		const uploaded = await uploadGuildSound(harness, creator.token, guild.id);
		const sound = (await uploaded.json()) as {url: string; url_expires_at: number};
		const verificationUrl = (url: string) => {
			const parsed = new URL(url);
			parsed.pathname = parsed.pathname.slice(parsed.pathname.indexOf('/tetatet-soundboard/'));
			return parsed.toString();
		};
		const claims = verifySoundboardUrl(verificationUrl(sound.url), {
			secret: Config.mediaProxy.secretKey,
			nowSeconds: Math.floor(Date.now() / 1000),
		});
		expect(claims?.userId).toBe(creator.userId);
		expect((claims?.expiresAtSeconds ?? 0) * 1000).toBe(sound.url_expires_at);
		const root = `/tetatet/soundboard/guilds/${guild.id}/sounds`;
		const list = await harness.requestJson({path: root, headers: {authorization: plain.token}});
		const body = (await list.json()) as {sounds: Array<{url: string}>};
		const listed = verifySoundboardUrl(verificationUrl(body.sounds[0].url), {
			secret: Config.mediaProxy.secretKey,
			nowSeconds: Math.floor(Date.now() / 1000),
		});
		expect(listed?.userId).toBe(plain.userId);
		vi.spyOn(getGatewayService(), 'getUserPermissions').mockRejectedValueOnce(new Error('gateway'));
		const failure = await harness.requestJson({path: root, headers: {authorization: plain.token}});
		expect(failure.status).toBe(503);
		expect(await failure.json()).toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE'});
		expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(1);
	} finally {
		vi.restoreAllMocks();
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it.each([['guild', 'guild:']])(
	'replays a deletion that fails releasing the %s scope without releasing twice',
	async (_name, prefix) => {
		const {vi} = await import('vitest');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner} = await setupSoundboardGuild(harness);
			const ids: Array<string> = [];
			for (let i = 0; i < 2; i++) {
				const response = await uploadGuildSound(harness, owner.token, guild.id);
				ids.push(((await response.json()) as {id: string}).id);
			}
			const path = `/tetatet/soundboard/guilds/${guild.id}/sounds/${ids[0]}`;
			const headers = {authorization: owner.token};
			expect((await harness.requestJson({path, method: 'PATCH', headers, body: {is_default: true}})).status).toBe(200);
			expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(2);
			expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
			const original = deps.kv.releaseQuotaOnce.bind(deps.kv);
			const spy = vi.spyOn(deps.kv, 'releaseQuotaOnce').mockImplementation(async (scope, soundId) => {
				if (scope.startsWith(prefix)) throw new Error('release failed');
				return original(scope, soundId);
			});
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(500);
			expect((await new SoundboardRepository().getSound(BigInt(ids[0])))?.state).toBe('deleting');
			spy.mockRestore();
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(204);
			expect((await new SoundboardRepository().getSound(BigInt(ids[0])))?.state).toBe('deleted');
			expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(1);
			expect(await deps.kv.getQuota(`def:${guild.id}`)).toBeNull();
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(204);
			expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(1);
		} finally {
			vi.restoreAllMocks();
			resetSoundboardTestServices();
			await harness.shutdown();
		}
	},
);

describe('guild creation racing a purge', () => {
	afterEach(() => resetSoundboardTestServices());
	it('purges a sound whose commit was in flight when the purge started', async () => {
		const {vi} = await import('vitest');
		const {createGuildID} = await import('@app/api/BrandedTypes');
		const {purgeSoundboardGuildSounds} = await import('../SoundboardGuildSoundService');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner} = await setupSoundboardGuild(harness);
			let entered!: () => void;
			const reached = new Promise<void>((resolve) => {
				entered = resolve;
			});
			let release!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const original = SoundboardRepository.prototype.insertSound;
			vi.spyOn(SoundboardRepository.prototype, 'insertSound').mockImplementationOnce(async function (
				this: SoundboardRepository,
				row,
			) {
				entered();
				await gate;
				return original.call(this, row);
			});
			const upload = uploadGuildSound(harness, owner.token, guild.id);
			await reached;
			const purge = purgeSoundboardGuildSounds(createGuildID(BigInt(guild.id)));
			setTimeout(release, 100);
			expect((await upload).status).toBe(201);
			expect(await purge).toEqual({deleted: 1});
			const rows = await new SoundboardRepository().listByOwner('guild', BigInt(guild.id));
			expect(rows.filter((entry) => entry.state !== 'deleted')).toEqual([]);
			expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(0);
		} finally {
			vi.restoreAllMocks();
			await harness.shutdown();
		}
	});
	it('rejects a create that reaches its commit after the purge ran', async () => {
		const {createGuildID} = await import('@app/api/BrandedTypes');
		const {purgeSoundboardGuildSounds} = await import('../SoundboardGuildSoundService');
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const {guild, owner} = await setupSoundboardGuild(harness);
			const decoding = deps.probe;
			let release!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			let entered!: () => void;
			const reached = new Promise<void>((resolve) => {
				entered = resolve;
			});
			deps.probe = async (base64) => {
				entered();
				await gate;
				return decoding(base64);
			};
			const upload = uploadGuildSound(harness, owner.token, guild.id);
			await reached;
			expect(await purgeSoundboardGuildSounds(createGuildID(BigInt(guild.id)))).toEqual({deleted: 0});
			release();
			const response = await upload;
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_GUILD'});
			const rows = await new SoundboardRepository().listByOwner('guild', BigInt(guild.id));
			expect(rows).toEqual([]);
			expect(await deps.kv.getQuota(`guild:${guild.id}`)).toBe(0);
		} finally {
			await harness.shutdown();
		}
	});
});

it('hides pending sounds from deletion and removes their index during community purge', async () => {
	const {createGuildID} = await import('@app/api/BrandedTypes');
	const {purgeSoundboardGuildSounds} = await import('../SoundboardGuildSoundService');
	const {SoundboardSuggestionRepository} = await import('../SoundboardSuggestionRepository');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, owner} = await setupSoundboardGuild(harness);
		const response = await uploadGuildSound(harness, owner.token, guild.id);
		const sound = (await response.json()) as {id: string};
		const repo = new SoundboardRepository();
		const row = (await repo.getSound(BigInt(sound.id)))!;
		await repo.updateSound({...row, state: 'pending', approval: 'pending'});
		const index = new SoundboardSuggestionRepository();
		await index.insertIndex({
			user_id: row.creator_id,
			sound_id: row.sound_id,
			guild_id: row.owner_id,
			created_at: row.created_at,
		});
		const scopes = [`sug:${guild.id}`, `sugm:${guild.id}:${owner.userId}`];
		for (const scope of scopes) await deps.kv.seedQuota(scope, 1);
		expect(
			(
				await harness.requestJson({
					path: `/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`,
					method: 'DELETE',
					headers: {authorization: owner.token},
				})
			).status,
		).toBe(404);
		for (const scope of scopes) expect(await deps.kv.getQuota(scope)).toBe(1);
		expect(await purgeSoundboardGuildSounds(createGuildID(BigInt(guild.id)))).toEqual({deleted: 1});
		expect(await index.listIndexForUser(row.creator_id)).toEqual([]);
		for (const scope of scopes) expect(await deps.kv.getQuota(scope)).toBe(0);
	} finally {
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});

it('renames and deletes a legacy sound row through community routes', async () => {
	const {defineTable} = await import('@app/api/database/CassandraTableDsl');
	const {upsertOne} = await import('@app/api/database/CassandraQueryExecution');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const {guild, owner} = await setupSoundboardGuild(harness);
		const response = await uploadGuildSound(harness, owner.token, guild.id);
		const sound = (await response.json()) as {id: string};
		const repo = new SoundboardRepository();
		const row = (await repo.getSound(BigInt(sound.id)))!;
		const {approval: _a, reviewed_by: _b, reviewed_at: _c, review_reason: _d, ...legacy} = row;
		await repo.deleteSoundRows(row.sound_id, 'guild', row.owner_id);
		const table = defineTable<typeof legacy, 'sound_id'>({
			name: 'tetatet_sound',
			columns: [
				'sound_id',
				'owner_kind',
				'owner_id',
				'creator_id',
				'name',
				'emoji',
				'hash',
				'size_bytes',
				'duration_ms',
				'sample_rate',
				'is_default',
				'state',
				'created_at',
				'updated_at',
				'deleted_at',
				'retain_until',
			],
			primaryKey: ['sound_id'],
		});
		await upsertOne(table.upsertAll(legacy));
		expect(await repo.getSound(row.sound_id)).toMatchObject({
			approval: null,
			reviewed_by: null,
			reviewed_at: null,
			review_reason: null,
		});
		const path = `/tetatet/soundboard/guilds/${guild.id}/sounds/${sound.id}`;
		expect(
			(
				await harness.requestJson({
					path,
					method: 'PATCH',
					headers: {authorization: owner.token},
					body: {name: 'renamed'},
				})
			).status,
		).toBe(200);
		expect((await repo.getSound(row.sound_id))?.name).toBe('renamed');
		expect((await harness.requestJson({path, method: 'DELETE', headers: {authorization: owner.token}})).status).toBe(
			204,
		);
	} finally {
		resetSoundboardTestServices();
		await harness.shutdown();
	}
});
