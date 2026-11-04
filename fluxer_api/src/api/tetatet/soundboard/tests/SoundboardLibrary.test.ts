// SPDX-License-Identifier: AGPL-3.0-or-later
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {Config} from '@app/api/Config';
import {createDmChannel} from '@app/api/channel/tests/ChannelTestUtils';
import {createChannel, createGuild} from '@app/api/guild/tests/GuildTestUtils';
import {createApiTestHarness} from '@app/api/test/ApiTestHarness';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {soundboardTombstoneKey, soundLockKey} from '../SoundboardKeys';
import {SoundboardRepository} from '../SoundboardRepository';
import {registerSoundboardRoutes} from '../SoundboardRoutes';
import {installSoundboardTestServices, resetSoundboardTestServices} from '../testing/SoundboardTestServices';
import {makeTestWav} from '../testing/SoundboardWavFixtures';

describe('soundboard library', () => {
	afterEach(() => resetSoundboardTestServices());
	it('renames, restricts access, deletes once and lists a DM picker', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const owner = await createTestAccount(harness);
			const other = await createTestAccount(harness);
			const headers = {authorization: owner.token};
			const root = '/tetatet/soundboard/@me/sounds';
			const upload = await harness.requestJson({
				path: root,
				method: 'POST',
				headers,
				body: {
					name: 'before',
					audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64'),
				},
			});
			expect(upload.status).toBe(201);
			const sound = (await upload.json()) as {id: string; hash: string};
			const path = `${root}/${sound.id}`;
			const rename = await harness.requestJson({path, method: 'PATCH', headers, body: {name: 'after'}});
			expect(rename.status).toBe(200);
			expect(await rename.json()).toMatchObject({name: 'after'});
			const forbidden = await harness.requestJson({
				path,
				method: 'PATCH',
				headers: {authorization: other.token},
				body: {name: 'x'},
			});
			expect(forbidden.status).toBe(404);
			const dm = await createDmChannel(harness, owner.token, other.userId);
			const picker = await harness.requestJson({path: `/tetatet/soundboard/channels/${dm.id}/picker`, headers});
			expect(picker.status).toBe(200);
			const outsider = await createTestAccount(harness);
			const notRecipient = await harness.requestJson({
				path: `/tetatet/soundboard/channels/${dm.id}/picker`,
				headers: {authorization: outsider.token},
			});
			expect(notRecipient.status).toBe(404);
			expect(await notRecipient.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_CHANNEL'});
			const guild = await createGuild(harness, owner.token, 'Test Guild');
			const channel = await createChannel(harness, owner.token, guild.id, 'text');
			const guildPicker = await harness.requestJson({
				path: `/tetatet/soundboard/channels/${channel.id}/picker`,
				headers,
			});
			expect(guildPicker.status).toBe(403);
			expect(await guildPicker.json()).toMatchObject({code: 'SOUNDBOARD_CHANNEL_NOT_SUPPORTED'});
			const nonMember = await harness.requestJson({
				path: `/tetatet/soundboard/channels/${channel.id}/picker`,
				headers: {authorization: outsider.token},
			});
			expect(nonMember.status).toBe(404);
			expect(await nonMember.json()).toMatchObject({code: 'SOUNDBOARD_UNKNOWN_CHANNEL'});
			expect(((await picker.json()) as {personal: Array<unknown>}).personal).toHaveLength(1);
			const deletions = await Promise.all([
				harness.requestJson({path, method: 'DELETE', headers}),
				harness.requestJson({path, method: 'DELETE', headers}),
			]);
			expect(deletions.some((response) => response.status === 204)).toBe(true);
			expect(deletions.every((response) => response.status === 204 || response.status === 409)).toBe(true);
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(204);
			expect(await deps.kv.getQuota(`user:${owner.userId}`)).toBe(0);
			expect(deps.evictions).toEqual([{sound_ids: [sound.id], hashes: [sound.hash]}]);
			expect(
				await harness.storageService.getObjectMetadata(Config.s3.buckets.cdn, soundboardTombstoneKey(sound.id)),
			).not.toBeNull();
			const row = await new SoundboardRepository().getSound(BigInt(sound.id));
			expect(row?.state).toBe('deleted');
			const listing = await harness.requestJson({path: '/tetatet/soundboard/@me', headers});
			expect(((await listing.json()) as {sounds: Array<unknown>}).sounds).toEqual([]);
			expect((row?.retain_until?.getTime() ?? 0) - (row?.deleted_at?.getTime() ?? 0)).toBe(30 * 86400000);
			expect((await harness.requestJson({path, method: 'PATCH', headers, body: {name: 'later'}})).status).toBe(404);
		} finally {
			await harness.shutdown();
		}
	});
	it('serializes rename and delete and retries a failed tombstone write', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const owner = await createTestAccount(harness);
			const headers = {authorization: owner.token};
			const root = '/tetatet/soundboard/@me/sounds';
			const uploaded = await harness.requestJson({
				path: root,
				method: 'POST',
				headers,
				body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64')},
			});
			const sound = (await uploaded.json()) as {id: string};
			const path = `${root}/${sound.id}`;
			await deps.kv.withLock(soundLockKey(sound.id), 30, async () => {
				const blocked = await harness.requestJson({path, method: 'PATCH', headers, body: {name: 'blocked'}});
				expect(blocked.status).toBe(409);
			});
			harness.storageService.configure({shouldFailUpload: true});
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(500);
			expect((await new SoundboardRepository().getSound(BigInt(sound.id)))?.state).toBe('deleting');
			harness.storageService.configure({shouldFailUpload: false});
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(204);
			expect(await deps.kv.getQuota(`user:${owner.userId}`)).toBe(0);
		} finally {
			await harness.shutdown();
		}
	});

	it('keeps a paused rename and delete serialized', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			await installSoundboardTestServices(harness);
			const owner = await createTestAccount(harness);
			const headers = {authorization: owner.token};
			const root = '/tetatet/soundboard/@me/sounds';
			const uploaded = await harness.requestJson({
				path: root,
				method: 'POST',
				headers,
				body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64')},
			});
			const sound = (await uploaded.json()) as {id: string};
			const path = `${root}/${sound.id}`;
			let release!: () => void;
			let entered!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const started = new Promise<void>((resolve) => {
				entered = resolve;
			});
			const original = SoundboardRepository.prototype.updateSound;
			const spy = vi.spyOn(SoundboardRepository.prototype, 'updateSound').mockImplementationOnce(async function (
				this: SoundboardRepository,
				row,
			) {
				entered();
				await gate;
				return original.call(this, row);
			});
			const rename = harness.requestJson({path, method: 'PATCH', headers, body: {name: 'renamed'}});
			await started;
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(409);
			release();
			expect((await rename).status).toBe(200);
			spy.mockRestore();
			expect((await harness.requestJson({path, method: 'DELETE', headers})).status).toBe(204);
			expect((await new SoundboardRepository().getSound(BigInt(sound.id)))?.state).toBe('deleted');
		} finally {
			vi.restoreAllMocks();
			await harness.shutdown();
		}
	});
	it('preserves a shared object in the eviction request and writes retention', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		try {
			const deps = await installSoundboardTestServices(harness);
			const owner = await createTestAccount(harness);
			const headers = {authorization: owner.token};
			const root = '/tetatet/soundboard/@me/sounds';
			const body = {
				name: 'sound',
				audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64'),
			};
			const first = await harness.requestJson({path: root, method: 'POST', headers, body});
			const sound = (await first.json()) as {id: string; hash: string};
			expect((await harness.requestJson({path: root, method: 'POST', headers, body})).status).toBe(201);
			expect((await harness.requestJson({path: `${root}/${sound.id}`, method: 'DELETE', headers})).status).toBe(204);
			expect(deps.evictions).toEqual([{sound_ids: [sound.id], hashes: []}]);
			const repo = new SoundboardRepository();
			const row = await repo.getSound(BigInt(sound.id));
			expect(await repo.listRetention(row!.retain_until!.toISOString().slice(0, 10))).toMatchObject([
				{sound_id: BigInt(sound.id), hash: sound.hash},
			]);
		} finally {
			await harness.shutdown();
		}
	});
	it('shares mint and mutate IP buckets across accounts', async () => {
		const harness = await createApiTestHarness({registerRoutes: registerSoundboardRoutes});
		const previous = Config.dev.disableRateLimits;
		try {
			await installSoundboardTestServices(harness);
			const accounts = await Promise.all([
				createTestAccount(harness),
				createTestAccount(harness),
				createTestAccount(harness),
			]);
			const root = '/tetatet/soundboard/@me/sounds';
			const body = {
				name: 'sound',
				audio: Buffer.from(makeTestWav({sampleRate: 8000, durationMs: 200})).toString('base64'),
			};
			const sounds = await Promise.all(
				accounts.map(async (account) => {
					const response = await harness.requestJson({
						path: root,
						method: 'POST',
						headers: {authorization: account.token},
						body,
					});
					return (await response.json()) as {id: string};
				}),
			);
			Config.dev.disableRateLimits = false;
			for (let i = 0; i < 61; i++) {
				const index = i % 3;
				const response = await harness.requestJson({
					path: `${root}/${sounds[index].id}`,
					method: 'PATCH',
					headers: {authorization: accounts[index].token},
					body: {name: 'renamed'},
				});
				expect(response.status).toBe(i === 60 ? 429 : 200);
			}
			for (let i = 0; i < 121; i++) {
				const response = await harness.requestJson({
					path: '/tetatet/soundboard/@me',
					headers: {authorization: accounts[i % 3].token},
				});
				expect(response.status).toBe(i === 120 ? 429 : 200);
			}
		} finally {
			Config.dev.disableRateLimits = previous;
			await harness.shutdown();
		}
	}, 30000);
});
