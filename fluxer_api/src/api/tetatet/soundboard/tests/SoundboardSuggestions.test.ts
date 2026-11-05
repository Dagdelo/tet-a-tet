// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {Config} from '@app/api/Config';
import {addMemberRole, createChannel, createRole, setupTestGuildWithMembers} from '@app/api/guild/tests/GuildTestUtils';
import {getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import {banUser} from '@app/api/moderation/tests/ModerationTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {ChannelOverwriteTypes, Permissions} from '@fluxer/constants/src/ChannelConstants';
import {
	SoundboardSuggestionEntry,
	SoundboardSuggestionListResponse,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import {afterEach, expect, it, vi} from 'vitest';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {SoundboardSuggestionRepository} from '../SoundboardSuggestionRepository';
import {verifySoundboardUrl} from '../SoundboardUrlSigner';
import {setSuggestionsAllowed, setupSoundboardGuild, suggestGuildSound} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => {
	vi.restoreAllMocks();
	resetSoundboardTestServices();
});
it('authorizes the channel, lists and withdraws suggestions across policy and permission changes', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		const path = `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`;
		const suggest = (token = ctx.plain.token, channel = ctx.channel.id) =>
			suggestGuildSound(harness, token, ctx.guild.id, channel);
		const get = (token: string, suffix = '') =>
			harness.requestJson({path: path + suffix, headers: {authorization: token}});
		const picker = (token: string) =>
			harness.requestJson({
				path: `/tetatet/soundboard/channels/${ctx.channel.id}/picker`,
				headers: {authorization: token},
			});
		expect(await (await suggest()).json()).toMatchObject({code: 'SOUNDBOARD_SUGGESTIONS_DISABLED'});
		expect(await (await picker(ctx.plain.token)).json()).toMatchObject({suggestions_allowed: false});
		expect((await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true)).status).toBe(200);
		expect(await (await picker(ctx.plain.token)).json()).toMatchObject({suggestions_allowed: true});
		expect(await (await picker(ctx.creator.token)).json()).toMatchObject({suggestions_allowed: false});
		expect(await (await suggest(ctx.creator.token)).json()).toMatchObject({code: 'SOUNDBOARD_SUGGESTION_NOT_NEEDED'});
		expect((await suggest(ctx.outsider.token)).status).toBe(404);
		expect(await (await suggest(ctx.plain.token, '1')).json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_CHANNEL'});
		const other = await setupTestGuildWithMembers(harness, 0);
		const otherVoice = await createChannel(harness, other.owner.token, other.guild.id, 'voice', 2);
		expect(await (await suggest(ctx.plain.token, otherVoice.id)).json()).toMatchObject({
			code: 'SOUNDBOARD_UNKNOWN_CHANNEL',
		});
		const text = await createChannel(harness, ctx.owner.token, ctx.guild.id, 'text', 0);
		expect(await (await suggest(ctx.plain.token, text.id)).json()).toMatchObject({
			code: 'SOUNDBOARD_CHANNEL_NOT_SUPPORTED',
		});
		const deny = async (permission: bigint) =>
			harness.requestJson({
				path: `/channels/${ctx.channel.id}/permissions/${ctx.plain.userId}`,
				method: 'PUT',
				headers: {authorization: ctx.owner.token, 'X-Fluxer-Features': 'soundboard_permission'},
				body: {type: ChannelOverwriteTypes.MEMBER, allow: '0', deny: String(permission)},
			});
		await deny(Permissions.VIEW_CHANNEL);
		expect(await (await suggest()).json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_CHANNEL'});
		await deny(Permissions.USE_SOUNDBOARD);
		expect(await (await suggest()).json()).toMatchObject({
			code: 'SOUNDBOARD_MISSING_PERMISSION',
			permission: 'USE_SOUNDBOARD',
		});
		await deny(0n);
		const guildId = createGuildID(BigInt(ctx.guild.id));
		const userId = createUserID(BigInt(ctx.plain.userId));
		const repo = getGuildRepository();
		const member = (await repo.getMember(guildId, userId))!;
		await repo.upsertMember({...member.toRow(), communication_disabled_until: new Date(Date.now() + 3600000)});
		expect(await (await suggest()).json()).toMatchObject({code: 'SOUNDBOARD_TIMED_OUT'});
		expect(await (await picker(ctx.plain.token)).json()).toMatchObject({suggestions_allowed: false});
		await repo.upsertMember({...member.toRow(), communication_disabled_until: null});
		const before = Date.now();
		deps.setNow(before);
		const createdResponse = await suggest();
		expect(createdResponse.status).toBe(201);
		const created = SoundboardSuggestionEntry.parse(await createdResponse.json());
		expect(created).toMatchObject({status: 'pending', sound: {creator_id: ctx.plain.userId}});
		const claims = (url: string) => {
			const parsed = new URL(url);
			parsed.pathname = parsed.pathname.slice(parsed.pathname.indexOf('/tetatet-soundboard/'));
			return verifySoundboardUrl(parsed.toString(), {
				secret: Config.mediaProxy.secretKey,
				nowSeconds: Math.floor(before / 1000),
			});
		};
		expect(claims(created.sound.url!)?.userId).toBe(ctx.plain.userId);
		expect((await new SoundboardSuggestionRepository().listIndexForUser(userId))[0].created_at.getTime()).toBe(before);
		expect((await get(ctx.plain.token)).status).toBe(403);
		const approver = SoundboardSuggestionListResponse.parse(await (await get(ctx.creator.token)).json());
		expect(approver.suggestions).toHaveLength(1);
		expect(claims(approver.suggestions[0].sound.url!)?.userId).toBe(ctx.creator.userId);
		expect(approver.users.map((u: {id: string}) => u.id)).toContain(ctx.plain.userId);
		const mine = SoundboardSuggestionListResponse.parse(await (await get(ctx.plain.token, '/@me')).json());
		expect(claims(mine.suggestions[0].sound.url!)?.userId).toBe(ctx.plain.userId);
		const request = (path: string, method: 'PUT' | 'POST', token: string, body?: object) =>
			harness.requestJson({path, method, headers: {authorization: token}, ...(body ? {body} : {})});
		expect(
			(await request(`/tetatet/soundboard/@me/favorites/${created.sound.id}`, 'PUT', ctx.plain.token)).status,
		).toBe(404);
		expect(
			await (
				await request('/tetatet/soundboard/@me/pins', 'PUT', ctx.plain.token, {
					slots: [{kind: 'favorite', id: created.sound.id}],
				})
			).json(),
		).toMatchObject({code: 'SOUNDBOARD_INVALID_PIN'});
		expect(
			(await request(`/tetatet/soundboard/guilds/${ctx.guild.id}/blocks/${created.sound.id}`, 'PUT', ctx.owner.token))
				.status,
		).toBe(404);
		expect(await deps.kv.getQuota(`guild:${ctx.guild.id}`)).toBeNull();

		expect(await (await get(ctx.manager.token, '/@me')).json()).toMatchObject({suggestions: []});
		expect(await (await picker(ctx.plain.token)).json()).toMatchObject({personal: []});
		expect(
			await (
				await harness.requestJson({
					path: `/tetatet/soundboard/guilds/${ctx.guild.id}/sounds`,
					headers: {authorization: ctx.plain.token},
				})
			).json(),
		).toMatchObject({sounds: []});
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, false);
		const role = await createRole(harness, ctx.owner.token, ctx.guild.id, {
			name: 'gained',
			permissions: String(Permissions.CREATE_EXPRESSIONS),
		});
		await addMemberRole(harness, ctx.owner.token, ctx.guild.id, ctx.plain.userId, role.id);
		expect(
			SoundboardSuggestionListResponse.parse(await (await get(ctx.plain.token, '/@me')).json()).suggestions,
		).toHaveLength(1);
		const withdraw = (token: string) =>
			harness.requestJson({path: `${path}/${created.sound.id}`, method: 'DELETE', headers: {authorization: token}});
		expect((await withdraw(ctx.creator.token)).status).toBe(404);
		const withdrawn = SoundboardSuggestionEntry.parse(await (await withdraw(ctx.plain.token)).json());
		expect(withdrawn).toMatchObject({status: 'withdrawn'});
		expect(withdrawn.sound.url).toBeUndefined();
		expect((await withdraw(ctx.plain.token)).status).toBe(404);
		expect(
			SoundboardSuggestionListResponse.parse(await (await get(ctx.plain.token, '/@me')).json()).suggestions[0].status,
		).toBe('withdrawn');
		expect((await new SoundboardRepository().getSound(BigInt(created.sound.id)))?.state).toBe('deleted');
		expect(await deps.kv.getQuota(`sug:${ctx.guild.id}`)).toBe(0);
		expect(await deps.kv.getQuota(`sugm:${ctx.guild.id}:${ctx.plain.userId}`)).toBe(0);
		expect(await new SoundboardSuggestionRepository().listIndexForUser(userId)).toHaveLength(0);
	} finally {
		await harness.shutdown();
	}
});

it('enforces member quotas, cleans failed uploads and withdraws suggestions from a previous membership', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const failure = vi
			.spyOn(SoundboardSuggestionRepository.prototype, 'insertIndex')
			.mockRejectedValueOnce(new Error('index failed'));
		expect(
			await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
		).toMatchObject({code: 'SOUNDBOARD_UNAVAILABLE'});
		failure.mockRestore();
		const indexes = new SoundboardSuggestionRepository();
		const userId = createUserID(BigInt(ctx.plain.userId));
		const guildId = createGuildID(BigInt(ctx.guild.id));
		const suggest = (audio?: string) =>
			suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id, {audio});
		expect((await suggest('bad')).status).toBe(400);
		expect(await indexes.listIndexForUser(userId)).toHaveLength(0);
		const ids: Array<string> = [];
		for (let i = 0; i < 3; i++) {
			const response = await suggest();
			expect(response.status).toBe(201);
			ids.push(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		}
		expect(await (await suggest()).json()).toMatchObject({code: 'MAX_SOUNDBOARD_SUGGESTIONS', scope: 'member', max: 3});
		expect(await indexes.listIndexForUser(userId)).toHaveLength(3);
		const repo = getGuildRepository();
		const member = (await repo.getMember(guildId, userId))!;
		await repo.upsertMember({...member.toRow(), joined_at: new Date(Date.now() + 10000)});
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`,
			headers: {authorization: ctx.creator.token},
		});
		expect(SoundboardSuggestionListResponse.parse(await response.json()).suggestions).toHaveLength(0);
		for (const id of ids) expect((await new SoundboardRepository().getSound(BigInt(id)))?.approval).toBe('withdrawn');
		expect(await indexes.listIndexForUser(userId)).toHaveLength(0);
		await repo.upsertMember(member.toRow());
		await deps.kv.markGuildPurging(ctx.guild.id);
		expect((await suggest()).status).toBe(404);
		expect(await indexes.listIndexForUser(userId)).toHaveLength(0);
	} finally {
		await harness.shutdown();
	}
});

it('keeps approved history through the exact 30 day boundary', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		const repo = new SoundboardRepository();
		const row = (await repo.getSound(id))!;
		const reviewedAt = Date.now();
		await repo.updateSound({...row, approval: 'approved', state: 'live', reviewed_at: new Date(reviewedAt)});
		const list = async () =>
			SoundboardSuggestionListResponse.parse(
				await (
					await harness.requestJson({
						path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions/@me`,
						headers: {authorization: ctx.plain.token},
					})
				).json(),
			);
		deps.setNow(reviewedAt + 30 * 86400000);
		expect((await list()).suggestions).toHaveLength(1);
		deps.setNow(reviewedAt + 30 * 86400000 + 1);
		expect((await list()).suggestions).toHaveLength(0);
	} finally {
		await harness.shutdown();
	}
});

it('releases the member reservation when the community is full', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {owner, members, guild} = await setupTestGuildWithMembers(harness, 8);
		const channel = await createChannel(harness, owner.token, guild.id, 'voice', 2);
		await setSuggestionsAllowed(harness, owner.token, guild.id, true);
		for (let i = 0; i < 20; i++) {
			const response = await suggestGuildSound(harness, members[Math.floor(i / 3)].token, guild.id, channel.id);
			expect(response.status).toBe(201);
		}
		const response = await suggestGuildSound(harness, members[6].token, guild.id, channel.id);
		expect(await response.json()).toMatchObject({code: 'MAX_SOUNDBOARD_SUGGESTIONS', scope: 'community', max: 20});
		expect(await deps.kv.getQuota(`sug:${guild.id}`)).toBe(20);
		expect(await deps.kv.getQuota(`sugm:${guild.id}:${members[6].userId}`)).toBe(2);
		expect(await new SoundboardSuggestionRepository().listIndexForUser(BigInt(members[6].userId))).toHaveLength(2);
	} finally {
		await harness.shutdown();
	}
});

it('withdraws a pending suggestion when the member row is gone', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const response = await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		await getGuildRepository().deleteMember(
			createGuildID(BigInt(ctx.guild.id)),
			createUserID(BigInt(ctx.plain.userId)),
		);
		const list = await harness.requestJson({
			path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`,
			headers: {authorization: ctx.creator.token},
		});
		expect(SoundboardSuggestionListResponse.parse(await list.json()).suggestions).toHaveLength(0);
		expect((await new SoundboardRepository().getSound(id))?.approval).toBe('withdrawn');
	} finally {
		await harness.shutdown();
	}
});

it('loads only pending owner rows in bounded batches for the approver list', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		deps.setNow(Date.now());
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const path = `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`;
		const first = SoundboardSuggestionEntry.parse(
			await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
		);
		const second = SoundboardSuggestionEntry.parse(
			await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
		);
		await harness.requestJson({
			path: `${path}/${second.sound.id}`,
			method: 'DELETE',
			headers: {authorization: ctx.plain.token},
		});
		const repo = new SoundboardRepository();
		const owners = await repo.listByOwner('guild', BigInt(ctx.guild.id));
		const pending = owners.find((row) => row.sound_id === BigInt(first.sound.id))!;
		const withdrawn = owners.find((row) => row.sound_id === BigInt(second.sound.id))!;
		vi.spyOn(SoundboardRepository.prototype, 'listByOwner').mockResolvedValue([
			...Array.from({length: 25}, () => pending),
			withdrawn,
		]);
		const getSound = SoundboardRepository.prototype.getSound;
		let active = 0;
		let maxActive = 0;
		const reads = vi.spyOn(SoundboardRepository.prototype, 'getSound').mockImplementation(async (id) => {
			active++;
			maxActive = Math.max(maxActive, active);
			try {
				await new Promise((resolve) => setTimeout(resolve, 1));
				return await getSound.call(repo, id);
			} finally {
				active--;
			}
		});
		const response = await harness.requestJson({path, headers: {authorization: ctx.creator.token}});
		expect(response.status).toBe(200);
		expect(SoundboardSuggestionListResponse.parse(await response.json()).suggestions).toHaveLength(25);
		expect(reads).toHaveBeenCalledTimes(25);
		expect(reads).not.toHaveBeenCalledWith(BigInt(second.sound.id));
		expect(maxActive).toBeLessThanOrEqual(20);
	} finally {
		await harness.shutdown();
	}
});

it('approves the same object, enforces default permissions, and audits both decisions', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		deps.setNow(Date.now());
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const create = async () =>
			SoundboardSuggestionEntry.parse(
				await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
			);
		const first = await create();
		const path = `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`;
		const decide = (id: string, action: string, token: string, body: object) =>
			harness.requestJson({path: `${path}/${id}/${action}`, method: 'POST', headers: {authorization: token}, body});
		expect((await decide(first.sound.id, 'approve', ctx.creator.token, {is_default: true})).status).toBe(403);
		expect((await decide(first.sound.id, 'approve', ctx.manager.token, {is_default: true})).status).toBe(403);
		const uploads = harness.storageService.uploadObjectSpy.mock.calls.length;
		const response = await decide(first.sound.id, 'approve', ctx.admin.token, {
			name: 'renamed',
			emoji: '🎵',
			is_default: true,
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			id: first.sound.id,
			hash: first.sound.hash,
			name: 'renamed',
			emoji: '🎵',
			is_default: true,
		});
		expect(harness.storageService.uploadObjectSpy).toHaveBeenCalledTimes(uploads);
		expect(deps.evictions).toHaveLength(0);
		for (const [scope, count] of [
			[`guild:${ctx.guild.id}`, 1],
			[`def:${ctx.guild.id}`, 1],
			[`sug:${ctx.guild.id}`, 0],
			[`sugm:${ctx.guild.id}:${ctx.plain.userId}`, 0],
		] as const)
			expect(await deps.kv.getQuota(scope)).toBe(count);
		expect(await new SoundboardSuggestionRepository().listIndexForUser(BigInt(ctx.plain.userId))).toHaveLength(0);
		const mine = await harness.requestJson({path: `${path}/@me`, headers: {authorization: ctx.plain.token}});
		expect(SoundboardSuggestionListResponse.parse(await mine.json()).suggestions[0].status).toBe('approved');
		const second = await create();
		expect((await decide(second.sound.id, 'reject', ctx.plain.token, {reason: 'loud'})).status).toBe(403);
		expect((await decide(second.sound.id, 'reject', ctx.creator.token, {reason: 'loud'})).status).toBe(204);
		expect((await decide(second.sound.id, 'reject', ctx.creator.token, {})).status).toBe(404);
		const rejected = SoundboardSuggestionListResponse.parse(
			await (await harness.requestJson({path: `${path}/@me`, headers: {authorization: ctx.plain.token}})).json(),
		).suggestions.find((s) => s.sound.id === second.sound.id)!;
		expect(rejected).toMatchObject({status: 'rejected', reason: 'loud'});
		expect(rejected.sound.url).toBeUndefined();
		await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, `soundboard/tombstones/${second.sound.id}`);
		for (const [action, key] of [
			[236, 'new_value'],
			[237, 'old_value'],
		] as const) {
			const audit = (await (
				await harness.requestJson({
					path: `/guilds/${ctx.guild.id}/audit-logs?action_type=${action}`,
					headers: {authorization: ctx.owner.token},
				})
			).json()) as {users: Array<{id: string}>; audit_log_entries: Array<{changes: Array<Record<string, unknown>>}>};
			expect(audit.users.map((user) => user.id)).toContain(ctx.plain.userId);
			expect(audit.audit_log_entries[0].changes).toContainEqual(
				expect.objectContaining({key: 'creator_id', [key]: ctx.plain.userId}),
			);
			expect(audit.audit_log_entries[0].changes).toContainEqual(
				expect.objectContaining(
					action === 236 ? {key: 'suggested_name', new_value: 'suggestion'} : {key: 'reason', old_value: 'loud'},
				),
			);
		}
		const third = await create();
		expect((await decide(third.sound.id, 'reject', ctx.creator.token, {})).status).toBe(204);
		expect((await new SoundboardRepository().getSound(BigInt(third.sound.id)))?.review_reason).toBeNull();
	} finally {
		await harness.shutdown();
	}
});

it.each(['guild-reserve', 'default-reserve', 'write', 'purge', 'commit', 'release', 'index'] as const)(
	'handles approval failure at %s',
	async (failure) => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const ctx = await setupSoundboardGuild(harness);
			deps.setNow(Date.now());
			await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
			const sound = SoundboardSuggestionEntry.parse(
				await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
			).sound;
			const guildScope = `guild:${ctx.guild.id}`;
			const defaultScope = `def:${ctx.guild.id}`;
			if (failure === 'guild-reserve' || failure === 'default-reserve') {
				const original = deps.kv.reserveQuota.bind(deps.kv);
				vi.spyOn(deps.kv, 'reserveQuota').mockImplementation((scope, ...args) =>
					scope === (failure === 'guild-reserve' ? guildScope : defaultScope)
						? Promise.reject(new Error('injected'))
						: original(scope, ...args),
				);
			}
			if (failure === 'write')
				vi.spyOn(SoundboardRepository.prototype, 'updateSound').mockRejectedValueOnce(new Error('injected'));
			if (failure === 'purge') await deps.kv.markGuildPurging(ctx.guild.id);
			if (failure === 'commit') vi.spyOn(deps.kv, 'commitQuota').mockRejectedValueOnce(new Error('injected'));
			if (failure === 'release') vi.spyOn(deps.kv, 'releaseQuotaOnce').mockRejectedValueOnce(new Error('injected'));
			if (failure === 'index')
				vi.spyOn(SoundboardSuggestionRepository.prototype, 'deleteIndex').mockRejectedValueOnce(new Error('injected'));
			const response = await harness.requestJson({
				path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions/${sound.id}/approve`,
				method: 'POST',
				headers: {authorization: ctx.admin.token},
				body: {is_default: true},
			});
			const written = ['commit', 'release', 'index'].includes(failure);
			const expectedStatus = failure === 'purge' ? 404 : 503;
			expect(response.status).toBe(written ? 200 : expectedStatus);
			expect((await new SoundboardRepository().getSound(BigInt(sound.id)))?.state).toBe(written ? 'live' : 'pending');
			if (written) {
				vi.restoreAllMocks();
				if (failure === 'release') {
					const scope = `sug:${ctx.guild.id}`;
					expect(await deps.kv.getQuota(scope)).toBe(1);
					await deps.kv.releaseQuotaOnce(scope, sound.id);
					await deps.kv.releaseQuotaOnce(scope, sound.id);
					expect(await deps.kv.getQuota(scope)).toBe(0);
				}
				if (failure === 'index') {
					// T4's prune will remove this stale index row once it sees the sound is approved.
					const markers = await new SoundboardSuggestionRepository().listIndexForUser(BigInt(ctx.plain.userId));
					expect(markers).toHaveLength(1);
					expect(markers[0]).toMatchObject({sound_id: BigInt(sound.id), guild_id: BigInt(ctx.guild.id)});
				}
				const {runReconcileSoundboardQuotas} = await import('@app/api/worker/tasks/tetatet/ReconcileSoundboardQuotas');
				deps.setNow(Date.now() + 700000);
				await runReconcileSoundboardQuotas(new Date(Date.now() + 700000));
				const {countLiveForQuotaScope} = await import('../SoundboardQuotaScopes');
				for (const scope of [
					guildScope,
					defaultScope,
					`sug:${ctx.guild.id}`,
					`sugm:${ctx.guild.id}:${ctx.plain.userId}`,
				])
					expect(await deps.kv.getQuota(scope)).toBe(await countLiveForQuotaScope(scope));
			}
			if (!written) {
				expect((await deps.kv.getQuota(guildScope)) ?? 0).toBe(0);
				expect((await deps.kv.getQuota(defaultScope)) ?? 0).toBe(0);
			}
		} finally {
			await harness.shutdown();
		}
	},
);

it.each(['approve', 'withdraw', 'reject', 'purge'] as const)('serializes approval racing %s', async (opponent) => {
	const {purgeSoundboardGuildSounds} = await import('../SoundboardGuildSoundService');
	const {countLiveForQuotaScope} = await import('../SoundboardQuotaScopes');
	for (const otherFirst of [false, true]) {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		let unblock = () => {};
		try {
			const deps = await installSoundboardTestServices(harness);
			const ctx = await setupSoundboardGuild(harness);
			const now = Date.now();
			deps.setNow(now);
			await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
			const sound = SoundboardSuggestionEntry.parse(
				await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
			).sound;
			const path = `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions/${sound.id}`;
			const approve = () =>
				harness.requestJson({
					path: `${path}/approve`,
					method: 'POST',
					headers: {authorization: ctx.creator.token},
					body: {},
				});
			const other = () => {
				if (opponent === 'purge') return purgeSoundboardGuildSounds(createGuildID(BigInt(ctx.guild.id)));
				if (opponent === 'withdraw')
					return harness.requestJson({path, method: 'DELETE', headers: {authorization: ctx.plain.token}});
				return harness.requestJson({
					path: `${path}/${opponent}`,
					method: 'POST',
					headers: {authorization: ctx.creator.token},
					body: {},
				});
			};
			let entered = () => {};
			const reachedWrite = new Promise<void>((resolve) => {
				entered = resolve;
			});
			const gate = new Promise<void>((resolve) => {
				unblock = resolve;
			});
			const originalUpdate = SoundboardRepository.prototype.updateSound;
			vi.spyOn(SoundboardRepository.prototype, 'updateSound').mockImplementationOnce(async function (
				this: SoundboardRepository,
				row,
			) {
				entered();
				await gate;
				return originalUpdate.call(this, row);
			});
			const first = otherFirst ? other() : approve();
			await reachedWrite;
			const second = otherFirst ? approve() : other();
			// Purge waits on the guild lifecycle lock while approval is writing.
			if (!(opponent === 'purge' && !otherFirst)) {
				const loser = await second;
				expect(loser).toBeInstanceOf(Response);
				expect((loser as Response).status).toBe(409);
			}
			unblock();
			const winner = await first;
			if (opponent === 'purge' && otherFirst) expect(winner).toEqual({deleted: 1});
			else expect((winner as Response).status).toBe(otherFirst && opponent === 'reject' ? 204 : 200);
			if (opponent === 'purge' && !otherFirst) expect(await second).toEqual({deleted: 1});
			const repo = new SoundboardRepository();
			const rows = await repo.listByOwner('guild', BigInt(ctx.guild.id));
			expect(rows).toHaveLength(1);
			expect(rows[0].sound_id).toBe(BigInt(sound.id));
			expect(rows[0].state).toBe(opponent === 'purge' || (otherFirst && opponent !== 'approve') ? 'deleted' : 'live');
			for (const scope of [
				`guild:${ctx.guild.id}`,
				`def:${ctx.guild.id}`,
				`sug:${ctx.guild.id}`,
				`sugm:${ctx.guild.id}:${ctx.plain.userId}`,
			]) {
				const live = (await countLiveForQuotaScope(scope)) ?? 0;
				expect((await deps.kv.getQuota(scope)) ?? 0).toBe(live);
				expect(await deps.kv.reconcileQuota(scope, live, await deps.kv.getQuotaVersion(scope), now, 600000)).toBe(
					'set',
				);
			}
			let auditCount = 0;
			for (const action of [236, 237]) {
				const response = await harness.requestJson({
					path: `/guilds/${ctx.guild.id}/audit-logs?action_type=${action}`,
					headers: {authorization: ctx.owner.token},
				});
				const audit = (await response.json()) as {audit_log_entries: Array<unknown>};
				auditCount += audit.audit_log_entries.length;
			}
			expect(auditCount).toBe(otherFirst && (opponent === 'withdraw' || opponent === 'purge') ? 0 : 1);
		} finally {
			unblock();
			vi.restoreAllMocks();
			resetSoundboardTestServices();
			await harness.shutdown();
		}
	}
});

it('clears every approval and deletion release marker after retention', async () => {
	const {setWorkerDependenciesForTest, clearWorkerDependencies} = await import('@app/api/worker/WorkerContext');
	const {runSweepSoundboardObjects} = await import('@app/api/worker/tasks/tetatet/SweepSoundboardObjects');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		setWorkerDependenciesForTest({storageService: harness.storageService});
		const ctx = await setupSoundboardGuild(harness);
		deps.setNow(Date.now());
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const sound = SoundboardSuggestionEntry.parse(
			await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
		).sound;
		const path = `/tetatet/soundboard/guilds/${ctx.guild.id}`;
		expect(
			(
				await harness.requestJson({
					path: `${path}/suggestions/${sound.id}/approve`,
					method: 'POST',
					headers: {authorization: ctx.admin.token},
					body: {is_default: true},
				})
			).status,
		).toBe(200);
		expect(
			(
				await harness.requestJson({
					path: `${path}/sounds/${sound.id}`,
					method: 'DELETE',
					headers: {authorization: ctx.admin.token},
				})
			).status,
		).toBe(204);
		const row = (await new SoundboardRepository().getSound(BigInt(sound.id)))!;
		const clear = vi.spyOn(deps.kv, 'clearQuotaRelease');
		deps.setNow(row.retain_until!.getTime() + 1);
		await runSweepSoundboardObjects(new Date(row.retain_until!.getTime() + 1));
		for (const scope of [
			`guild:${ctx.guild.id}`,
			`def:${ctx.guild.id}`,
			`sug:${ctx.guild.id}`,
			`sugm:${ctx.guild.id}:${ctx.plain.userId}`,
		])
			expect(clear).toHaveBeenCalledWith(scope, sound.id);
		expect(await new SoundboardRepository().getSound(BigInt(sound.id))).toBeNull();
	} finally {
		clearWorkerDependencies();
		await harness.shutdown();
	}
});

it('keeps suggestions pending when community or default capacity is full', async () => {
	const {uploadGuildSound} = await import('../testing/SoundboardGuildFixtures');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		deps.setNow(Date.now());
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const sound = SoundboardSuggestionEntry.parse(
			await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
		).sound;
		const root = `/tetatet/soundboard/guilds/${ctx.guild.id}`;
		for (let i = 0; i < 100; i++) {
			const response = await uploadGuildSound(harness, ctx.admin.token, ctx.guild.id);
			expect(response.status).toBe(201);
			if (i < 16) {
				const uploaded = (await response.json()) as {id: string};
				expect(
					(
						await harness.requestJson({
							path: `${root}/sounds/${uploaded.id}`,
							method: 'PATCH',
							headers: {authorization: ctx.admin.token},
							body: {is_default: true},
						})
					).status,
				).toBe(200);
			}
		}
		const approve = (body: object) =>
			harness.requestJson({
				path: `${root}/suggestions/${sound.id}/approve`,
				method: 'POST',
				headers: {authorization: ctx.admin.token},
				body,
			});
		expect(await (await approve({})).json()).toMatchObject({code: 'MAX_SOUNDBOARD_SOUNDS', max: 100});
		const sounds = await new SoundboardRepository().listByOwner('guild', BigInt(ctx.guild.id));
		const ordinary = sounds.find((s) => s.state === 'live' && !s.is_default)!;
		expect(
			(
				await harness.requestJson({
					path: `${root}/sounds/${ordinary.sound_id}`,
					method: 'DELETE',
					headers: {authorization: ctx.admin.token},
				})
			).status,
		).toBe(204);
		expect(await (await approve({is_default: true})).json()).toMatchObject({code: 'MAX_SOUNDBOARD_DEFAULTS', max: 16});
		expect(await deps.kv.getQuota(`guild:${ctx.guild.id}`)).toBe(99);
		expect(await deps.kv.getQuota(`def:${ctx.guild.id}`)).toBe(16);
		expect((await new SoundboardRepository().getSound(BigInt(sound.id)))?.state).toBe('pending');
	} finally {
		await harness.shutdown();
	}
});

it.each(['left', 'banned', 'rejoined'] as const)('withdraws on approval when the suggester has %s', async (state) => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		deps.setNow(Date.now());
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const sound = SoundboardSuggestionEntry.parse(
			await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
		).sound;
		const guildId = createGuildID(BigInt(ctx.guild.id));
		const userId = createUserID(BigInt(ctx.plain.userId));
		const repo = getGuildRepository();
		const member = (await repo.getMember(guildId, userId))!;
		if (state === 'left') await repo.deleteMember(guildId, userId);
		else if (state === 'banned') await banUser(harness, ctx.owner.token, ctx.guild.id, ctx.plain.userId);
		else await repo.upsertMember({...member.toRow(), joined_at: new Date(Date.now() + 10000)});
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions/${sound.id}/approve`,
			method: 'POST',
			headers: {authorization: ctx.creator.token},
			body: {},
		});
		expect(response.status).toBe(404);
		expect((await new SoundboardRepository().getSound(BigInt(sound.id)))?.approval).toBe('withdrawn');
	} finally {
		await harness.shutdown();
	}
});

it('dates the suggestion from the index write when the member rejoins during the probe', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const start = Date.now();
		deps.setNow(start);
		const decode = deps.probe;
		let reached!: () => void;
		const probing = new Promise<void>((resolve) => {
			reached = resolve;
		});
		let release!: () => void;
		const paused = new Promise<void>((resolve) => {
			release = resolve;
		});
		deps.probe = async (base64) => {
			reached();
			await paused;
			return decode(base64);
		};
		const pending = suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id);
		await probing;
		const repo = getGuildRepository();
		const guildId = createGuildID(BigInt(ctx.guild.id));
		const member = (await repo.getMember(guildId, createUserID(BigInt(ctx.plain.userId))))!;
		await repo.upsertMember({...member.toRow(), joined_at: new Date(start + 500)});
		deps.setNow(start + 1000);
		release();
		const response = await pending;
		expect(response.status).toBe(201);
		const id = BigInt(SoundboardSuggestionEntry.parse(await response.json()).sound.id);
		expect((await new SoundboardRepository().getSound(id))?.created_at.getTime()).toBe(start);
		const list = await harness.requestJson({
			path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions`,
			headers: {authorization: ctx.creator.token},
		});
		expect(SoundboardSuggestionListResponse.parse(await list.json()).suggestions).toHaveLength(0);
		expect((await new SoundboardRepository().getSound(id))?.approval).toBe('withdrawn');
	} finally {
		await harness.shutdown();
	}
});

it.each(['reject', 'withdraw'] as const)('completes %s when the index deletion fails', async (action) => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupSoundboardGuild(harness);
		deps.setNow(Date.now());
		await setSuggestionsAllowed(harness, ctx.governor.token, ctx.guild.id, true);
		const sound = SoundboardSuggestionEntry.parse(
			await (await suggestGuildSound(harness, ctx.plain.token, ctx.guild.id, ctx.channel.id)).json(),
		).sound;
		vi.spyOn(SoundboardSuggestionRepository.prototype, 'deleteIndex').mockRejectedValueOnce(new Error('injected'));
		const path = `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions/${sound.id}`;
		const response =
			action === 'reject'
				? await harness.requestJson({
						path: `${path}/reject`,
						method: 'POST',
						headers: {authorization: ctx.creator.token},
						body: {reason: 'loud'},
					})
				: await harness.requestJson({path, method: 'DELETE', headers: {authorization: ctx.plain.token}});
		expect(response.status).toBe(action === 'reject' ? 204 : 200);
		const row = await new SoundboardRepository().getSound(BigInt(sound.id));
		expect(row).toMatchObject({state: 'deleted', approval: action === 'reject' ? 'rejected' : 'withdrawn'});
		if (action === 'withdraw') expect(await response.json()).toMatchObject({status: 'withdrawn'});
		else {
			const audit = (await (
				await harness.requestJson({
					path: `/guilds/${ctx.guild.id}/audit-logs?action_type=237`,
					headers: {authorization: ctx.owner.token},
				})
			).json()) as {audit_log_entries: Array<unknown>};
			expect(audit.audit_log_entries).toHaveLength(1);
		}
	} finally {
		await harness.shutdown();
	}
});

it('makes an approved suggestion available to play in its community call', async () => {
	const {setupGuildCall} = await import('../testing/SoundboardCallGateway');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		deps.setNow(Date.now());
		await setSuggestionsAllowed(harness, ctx.owner.token, ctx.guild.id, true);
		const suggestion = SoundboardSuggestionEntry.parse(
			await (await suggestGuildSound(harness, ctx.sender.token, ctx.guild.id, ctx.channel.id)).json(),
		);
		expect((await ctx.play(ctx.sender, 'c0', 'pending-play-00000001', suggestion.sound.id)).status).toBe(403);
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/guilds/${ctx.guild.id}/suggestions/${suggestion.sound.id}/approve`,
			method: 'POST',
			headers: {authorization: ctx.owner.token},
			body: {},
		});
		expect(response.status).toBe(200);
		expect((await ctx.play(ctx.sender, 'c0', 'approved-play-0000001', suggestion.sound.id)).status).toBe(200);
		expect(ctx.gateway.events.length).toBeGreaterThan(0);
	} finally {
		await harness.shutdown();
	}
});
