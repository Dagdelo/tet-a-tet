// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID} from '@app/api/BrandedTypes';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {SOUNDBOARD_POLICY_DEFAULTS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {afterEach, expect, it, vi} from 'vitest';
import {soundboardPolicyLockKey} from '../SoundboardKeys';
import {getSoundboardPolicyRepository} from '../SoundboardPolicyRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {listAuditEntries, setupSoundboardGuild} from '../testing/SoundboardGuildFixtures';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';

afterEach(() => {
	vi.restoreAllMocks();
	resetSoundboardTestServices();
});
it('enforces access, validates and merges policies, and audits effective changes', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, plain, outsider, manager, governor, admin, owner} = await setupSoundboardGuild(harness);
		const path = `/tetatet/soundboard/guilds/${guild.id}/policy`;
		const get = (token: string) => harness.requestJson({path, headers: {authorization: token}});
		const patch = (token: string, body: object, reason?: string) =>
			harness.requestJson({
				path,
				method: 'PATCH',
				headers: {authorization: token, ...(reason ? {'x-audit-log-reason': reason} : {})},
				body,
			});
		expect(await (await get(plain.token)).json()).toEqual(SOUNDBOARD_POLICY_DEFAULTS);
		expect((await get(outsider.token)).status).toBe(404);
		const denied = await patch(manager.token, {cooldown_s: 10});
		expect(denied.status).toBe(403);
		expect(await denied.json()).toMatchObject({code: 'SOUNDBOARD_MISSING_PERMISSION', permission: 'MANAGE_GUILD'});
		expect(await (await patch(governor.token, {cooldown_s: 10}, 'policy change')).json()).toEqual({
			...SOUNDBOARD_POLICY_DEFAULTS,
			cooldown_s: 10,
		});
		expect(await (await patch(governor.token, {channel_limit_per_min: 5})).json()).toEqual({
			...SOUNDBOARD_POLICY_DEFAULTS,
			cooldown_s: 10,
			channel_limit_per_min: 5,
		});
		expect((await patch(admin.token, {allow_personal: false})).status).toBe(200);
		const saved = await (await get(plain.token)).json();
		expect(saved).toEqual({
			...SOUNDBOARD_POLICY_DEFAULTS,
			cooldown_s: 10,
			channel_limit_per_min: 5,
			allow_personal: false,
		});
		for (const body of [
			{cooldown_s: 61},
			{cooldown_s: -1},
			{cooldown_s: 1.5},
			{channel_limit_per_min: 0},
			{channel_limit_per_min: 31},
			{allow_personal: 'no'},
			{},
		]) {
			const response = await patch(governor.token, body);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({code: 'INVALID_FORM_BODY'});
			expect(await (await get(plain.token)).json()).toEqual(saved);
		}
		expect((await patch(governor.token, {cooldown_s: 10})).status).toBe(200);
		const audit = (await (
			await listAuditEntries(harness, owner.token, guild.id, AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE)
		).json()) as {
			audit_log_entries: Array<{
				target_id: string;
				reason: string;
				changes: Array<{key: string; old_value: unknown; new_value: unknown}>;
			}>;
		};
		const entries = audit.audit_log_entries.filter((e) => e.target_id === guild.id);
		expect(entries).toHaveLength(3);
		expect(entries.find((e) => e.reason === 'policy change')?.changes).toEqual([
			{key: 'cooldown_s', old_value: SOUNDBOARD_POLICY_DEFAULTS.cooldown_s, new_value: 10},
		]);
		expect(entries.flatMap((e) => e.changes)).toEqual(
			expect.arrayContaining([
				{key: 'channel_limit_per_min', old_value: SOUNDBOARD_POLICY_DEFAULTS.channel_limit_per_min, new_value: 5},
				{key: 'allow_personal', old_value: true, new_value: false},
			]),
		);
		await deps.resetFlag();
		for (const response of [await get(plain.token), await patch(governor.token, {cooldown_s: 1})]) {
			expect(response.status).toBe(404);
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_DISABLED'});
		}
	} finally {
		await harness.shutdown();
	}
});

it('serializes updates, retries stale writes and reports contention', async () => {
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		const deps = await installSoundboardTestServices(harness);
		const {guild, governor, owner} = await setupSoundboardGuild(harness);
		const path = `/tetatet/soundboard/guilds/${guild.id}/policy`;
		const patch = (body: object) =>
			harness.requestJson({path, method: 'PATCH', headers: {authorization: governor.token}, body});
		const guildId = createGuildID(BigInt(guild.id));
		const repo = getSoundboardPolicyRepository();
		await deps.kv.withLock(soundboardPolicyLockKey(guild.id), 10, async () => {
			const response = await patch({cooldown_s: 7});
			expect(response.status).toBe(409);
			expect(await response.json()).toMatchObject({code: 'SOUNDBOARD_POLICY_BUSY'});
		});
		const original = repo.compareAndSetPolicy.bind(repo);
		const losses = vi.spyOn(repo, 'compareAndSetPolicy').mockResolvedValue(false);
		expect((await patch({cooldown_s: 7})).status).toBe(409);
		expect(losses).toHaveBeenCalledTimes(3);
		expect(await repo.getPolicy(guildId)).toEqual(SOUNDBOARD_POLICY_DEFAULTS);
		const emptyAudit = (await (
			await listAuditEntries(harness, owner.token, guild.id, AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE)
		).json()) as {audit_log_entries: Array<unknown>};
		expect(emptyAudit.audit_log_entries).toHaveLength(0);
		losses.mockRestore();
		let reached!: () => void;
		let release!: () => void;
		const entered = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		vi.spyOn(repo, 'compareAndSetPolicy').mockImplementationOnce(async (...args) => {
			reached();
			await gate;
			return original(...args);
		});
		const a = patch({cooldown_s: 7});
		await entered;
		deps.setNow(Date.now() + 11000);
		expect((await patch({allow_personal: false})).status).toBe(200);
		release();
		expect((await a).status).toBe(200);
		expect(await repo.getPolicy(guildId)).toEqual({
			...SOUNDBOARD_POLICY_DEFAULTS,
			cooldown_s: 7,
			allow_personal: false,
		});
		const audit = (await (
			await listAuditEntries(harness, owner.token, guild.id, AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE)
		).json()) as {audit_log_entries: Array<{changes: Array<{key: string; old_value: unknown; new_value: unknown}>}>};
		expect(audit.audit_log_entries).toHaveLength(2);
		expect(audit.audit_log_entries.map((e) => e.changes)).toEqual(
			expect.arrayContaining([
				[{key: 'allow_personal', old_value: true, new_value: false}],
				[{key: 'cooldown_s', old_value: SOUNDBOARD_POLICY_DEFAULTS.cooldown_s, new_value: 7}],
			]),
		);
		const results = await Promise.all([patch({cooldown_s: 8}), patch({allow_external: false})]);
		expect(results.map((r) => r.status)).toEqual([200, 200]);
		expect(await repo.getPolicy(guildId)).toMatchObject({cooldown_s: 8, allow_external: false, allow_personal: false});
		const finalAudit = (await (
			await listAuditEntries(harness, owner.token, guild.id, AuditLogActionType.TETATET_SOUNDBOARD_POLICY_UPDATE)
		).json()) as {audit_log_entries: Array<{changes: Array<{key: string; old_value: unknown; new_value: unknown}>}>};
		expect(finalAudit.audit_log_entries).toHaveLength(4);
		expect(finalAudit.audit_log_entries.map((e) => e.changes)).toEqual(
			expect.arrayContaining([
				[{key: 'cooldown_s', old_value: 7, new_value: 8}],
				[{key: 'allow_external', old_value: true, new_value: false}],
			]),
		);
	} finally {
		await harness.shutdown();
	}
});

it('applies a policy update to the guild picker', async () => {
	const {setupGuildCall} = await import('../testing/SoundboardCallGateway');
	const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
	try {
		await installSoundboardTestServices(harness);
		const ctx = await setupGuildCall(harness);
		expect(await (await ctx.picker()).json()).toMatchObject({personal_allowed: true});
		const response = await harness.requestJson({
			path: `/tetatet/soundboard/guilds/${ctx.guild.id}/policy`,
			method: 'PATCH',
			headers: {authorization: ctx.owner.token},
			body: {allow_personal: false},
		});
		expect(response.status).toBe(200);
		expect(await (await ctx.picker()).json()).toMatchObject({personal_allowed: false});
	} finally {
		await harness.shutdown();
	}
});
