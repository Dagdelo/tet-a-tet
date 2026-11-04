// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	SOUNDBOARD_BLOCKS_FULL_ERROR_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SOUND_BUSY_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {
	applyBlock,
	applyUnblock,
	blockErrorOutcome,
	type SoundboardBlocksApi,
	SoundboardBlocksSync,
	type SoundboardBlocksView,
} from '@app/features/tetatet/soundboard/settings/SoundboardBlocksModel';
import {
	SoundboardBlockEntry,
	type SoundboardBlocksResponse,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_BLOCKS_FULL_ERROR_DESCRIPTOR: {id: 'blocks-full', message: 'blocks full'},
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR: {id: 'no-permission', message: 'no permission'},
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR: {id: 'save-failed', message: 'save failed'},
	SOUNDBOARD_SOUND_BUSY_DESCRIPTOR: {id: 'busy', message: 'busy'},
}));

const GUILD = '100000000000000001';
const OTHER = '100000000000000002';
const ACTOR = '100000000000000009';
const NOW = '2026-11-04T12:00:00.000Z';

function response(): SoundboardBlocksResponse {
	return {
		server_time: 1_000,
		blocked: [
			{
				sound_id: '300000000000000001',
				name: 'old',
				owner_id: OTHER,
				blocked_by: ACTOR,
				blocked_at: '2026-11-01T00:00:00.000Z',
			},
		],
		recent_external: [
			{
				sound_id: '300000000000000002',
				name: 'airhorn',
				emoji: null,
				owner_id: OTHER,
				duration_ms: 1200,
				last_played_at: 900,
				last_sender: null,
				blocked: false,
			},
			{
				sound_id: '300000000000000001',
				name: 'old',
				emoji: null,
				owner_id: OTHER,
				duration_ms: 800,
				last_played_at: 800,
				last_sender: null,
				blocked: true,
			},
		],
	};
}

describe('applyBlock', () => {
	it('blocks from a recent external entry, flags it and adds one blocked entry', () => {
		const source = {sound_id: '300000000000000002', name: 'airhorn', owner_id: OTHER};
		const next = applyBlock(response(), source, ACTOR, NOW);
		expect(next.recent_external[0]?.blocked).toBe(true);
		expect(next.blocked).toHaveLength(2);
		expect(next.blocked[0]).toEqual({...source, blocked_by: ACTOR, blocked_at: NOW});
		expect(SoundboardBlockEntry.safeParse(next.blocked[0]).success).toBe(true);

		const again = applyBlock(next, source, ACTOR, NOW);
		expect(again.blocked).toHaveLength(2);
	});

	it('blocks from a community sound row with the guild as owner', () => {
		const source = {sound_id: '300000000000000003', name: 'clap', owner_id: GUILD};
		const next = applyBlock(response(), source, ACTOR, NOW);
		expect(next.blocked[0]).toEqual({...source, blocked_by: ACTOR, blocked_at: NOW});
		expect(next.blocked[0]?.owner_id).toBe(GUILD);
		expect(SoundboardBlockEntry.safeParse(next.blocked[0]).success).toBe(true);
		expect(next.recent_external.map((entry) => entry.blocked)).toEqual([false, true]);
	});

	it('does not mutate its input', () => {
		const input = response();
		applyBlock(input, {sound_id: '300000000000000002', name: 'airhorn', owner_id: OTHER}, ACTOR, NOW);
		expect(input).toEqual(response());
	});
});

describe('applyUnblock', () => {
	it('removes the entry and clears the flag', () => {
		const next = applyUnblock(response(), '300000000000000001');
		expect(next.blocked).toEqual([]);
		expect(next.recent_external[1]?.blocked).toBe(false);
	});

	it('leaves other entries alone', () => {
		const next = applyUnblock(response(), '300000000000000002');
		expect(next.blocked).toHaveLength(1);
		expect(next.recent_external[1]?.blocked).toBe(true);
	});
});

describe('blockErrorOutcome', () => {
	it('maps each code', () => {
		expect(blockErrorOutcome('MAX_SOUNDBOARD_BLOCKS')).toEqual({
			kind: 'message',
			message: SOUNDBOARD_BLOCKS_FULL_ERROR_DESCRIPTOR,
		});
		expect(blockErrorOutcome('SOUNDBOARD_STATE_BUSY')).toEqual({
			kind: 'message',
			message: SOUNDBOARD_SOUND_BUSY_DESCRIPTOR,
		});
		expect(blockErrorOutcome('SOUNDBOARD_MISSING_PERMISSION')).toEqual({
			kind: 'message',
			message: SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
		});
		expect(blockErrorOutcome('SOUNDBOARD_UNKNOWN_SOUND')).toEqual({kind: 'reload'});
		expect(blockErrorOutcome('SOMETHING_ELSE')).toEqual({
			kind: 'message',
			message: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
		});
		expect(blockErrorOutcome(null)).toEqual({kind: 'message', message: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR});
	});
});

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	let reject: (error: unknown) => void = () => {};
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return {promise, resolve, reject};
}

function harness(guildId = GUILD) {
	const fetches: Array<{guildId: string; d: ReturnType<typeof deferred<SoundboardBlocksResponse>>}> = [];
	const writes: Array<{guildId: string; soundId: string; d: ReturnType<typeof deferred<void>>}> = [];
	const api: SoundboardBlocksApi = {
		fetch: (g) => {
			const d = deferred<SoundboardBlocksResponse>();
			fetches.push({guildId: g, d});
			return d.promise;
		},
		block: (g, soundId) => {
			const d = deferred<void>();
			writes.push({guildId: g, soundId, d});
			return d.promise;
		},
		unblock: (g, soundId) => {
			const d = deferred<void>();
			writes.push({guildId: g, soundId, d});
			return d.promise;
		},
		onLoadError: vi.fn(),
	};
	const views: Array<SoundboardBlocksView> = [];
	const sync = new SoundboardBlocksSync(api, (view) => views.push(view), guildId);
	return {sync, fetches, writes, views, api};
}

const AIRHORN = {sound_id: '300000000000000002', name: 'airhorn', owner_id: OTHER};

describe('SoundboardBlocksSync', () => {
	it('refetches instead of applying a GET that started before a block landed', async () => {
		const {sync, fetches, writes} = harness();
		const first = sync.reload();
		fetches[0]?.d.resolve(response());
		await first;
		const stale = sync.reload();
		const blocking = sync.block(AIRHORN, ACTOR, NOW);
		writes[0]?.d.resolve();
		await blocking;
		expect(sync.current.data?.blocked.map((entry) => entry.sound_id)).toContain(AIRHORN.sound_id);
		fetches[1]?.d.resolve(response());
		await vi.waitFor(() => expect(fetches).toHaveLength(3));
		expect(sync.current.data?.blocked.map((entry) => entry.sound_id)).toContain(AIRHORN.sound_id);
		fetches[2]?.d.resolve(applyBlock(response(), AIRHORN, ACTOR, NOW));
		await stale;
		expect(sync.current.status).toBe('ready');
		expect(sync.current.data?.recent_external[0]?.blocked).toBe(true);
	});

	it('keeps only the newest of two overlapping GETs', async () => {
		const {sync, fetches} = harness();
		const older = sync.reload();
		const newer = sync.reload();
		fetches[1]?.d.resolve(applyUnblock(response(), '300000000000000001'));
		await newer;
		fetches[0]?.d.resolve(response());
		await older;
		expect(sync.current.data?.blocked).toEqual([]);
	});

	it('never shows the previous guild response after a guild change', async () => {
		const {sync, fetches, api} = harness();
		const oldLoad = sync.reload();
		sync.setGuild('100000000000000003');
		expect(sync.current).toEqual({guildId: '100000000000000003', status: 'loading', data: null});
		const newLoad = sync.reload();
		expect(fetches[1]?.guildId).toBe('100000000000000003');
		fetches[0]?.d.resolve(response());
		await oldLoad;
		expect(sync.current.data).toBeNull();
		fetches[1]?.d.reject(new Error('boom'));
		await newLoad;
		expect(sync.current.status).toBe('error');
		expect(api.onLoadError).toHaveBeenCalledTimes(1);
	});

	it('drops a mutation result from the previous guild', async () => {
		const {sync, fetches, writes} = harness();
		const load = sync.reload();
		fetches[0]?.d.resolve(response());
		await load;
		const blocking = sync.block(AIRHORN, ACTOR, NOW);
		expect(writes[0]?.guildId).toBe(GUILD);
		sync.setGuild('100000000000000003');
		const next = sync.reload();
		fetches[1]?.d.resolve(applyUnblock(response(), '300000000000000001'));
		await next;
		writes[0]?.d.resolve();
		await blocking;
		expect(sync.current.guildId).toBe('100000000000000003');
		expect(sync.current.data?.blocked).toEqual([]);
		expect(fetches).toHaveLength(2);
	});

	it('applies an unblock onto the loaded data', async () => {
		const {sync, fetches, writes} = harness();
		const load = sync.reload();
		fetches[0]?.d.resolve(response());
		await load;
		const unblocking = sync.unblock('300000000000000001');
		writes[0]?.d.resolve();
		await unblocking;
		expect(sync.current.data?.blocked).toEqual([]);
		expect(sync.current.data?.recent_external[1]?.blocked).toBe(false);
	});
});
