// SPDX-License-Identifier: AGPL-3.0-or-later
import {createUserID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {isAccountClosed} from '@app/api/user/UserHelpers';
import {SOUNDBOARD_PLAY_MAX_AGE_MS, SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardError} from './SoundboardErrors';
import {PLAY_ISSUE_DEADLINE_MS} from './SoundboardPlayService';
import {favoritesQuotaScope, memberSuggestionQuotaScope, personalQuotaScope} from './SoundboardQuotaScopes';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import {deleteOwnedSound} from './SoundboardSoundService';
import {isIndexRowExpired, SoundboardSuggestionRepository} from './SoundboardSuggestionRepository';
import {withdrawSuggestionAsSystem} from './SoundboardSuggestionService';
import {deleteSoundboardUserData} from './SoundboardUserStateService';

const ACCOUNT_WRITE_FENCE_MS = 600_000;
const ACCOUNT_SETTLE_MARGIN_MS = 3_600_000;
const ACCOUNT_PLAY_QUIET_MS = PLAY_ISSUE_DEADLINE_MS + SOUNDBOARD_PLAY_MAX_AGE_MS + 1000;
const repo = new SoundboardRepository();
export interface AccountWriteFence {
	assertFresh(): void;
	isFresh(): boolean;
}
export async function openAccountWriteFence(userId: bigint): Promise<AccountWriteFence> {
	const user = await getUserRepository().findUnique(createUserID(userId));
	if (!user || isAccountClosed(user)) throw new SoundboardError(SoundboardErrorCodes.DISABLED, 404);
	const opened = getSoundboardDeps().now();
	const isFresh = () => getSoundboardDeps().now() - opened <= ACCOUNT_WRITE_FENCE_MS;
	return {
		isFresh,
		assertFresh: () => {
			if (!isFresh()) throw new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
		},
	};
}
async function ensureSettle(userId: bigint): Promise<void> {
	const now = new Date(getSoundboardDeps().now());
	await repo.upsertAccountSettle({
		bucket: 'open',
		user_id: userId,
		closed_at: now,
		settle_after: new Date(now.getTime() + ACCOUNT_SETTLE_MARGIN_MS),
		attempts: 0,
		last_error: null,
		updated_at: now,
	});
}
export async function deleteSoundboardAccountData(
	userId: bigint,
): Promise<{soundsDeleted: number; alreadyDeleted: number}> {
	await ensureSettle(userId);
	return cleanSoundboardAccount(userId);
}
export async function cleanSoundboardAccount(userId: bigint): Promise<{soundsDeleted: number; alreadyDeleted: number}> {
	const entries = await repo.listByOwner('user', userId);
	let soundsDeleted = 0,
		alreadyDeleted = 0,
		quietFrom: number | null = null;
	const unfinished: Array<string> = [];
	for (const entry of entries) {
		try {
			const result = await deleteOwnedSound(userId, entry.sound_id, {account: true});
			if (result.state === 'live') soundsDeleted++;
			else if (result.state === 'deleted') alreadyDeleted++;
			if (result.quietFrom !== null) quietFrom = Math.max(quietFrom ?? result.quietFrom, result.quietFrom);
		} catch (error) {
			if (error instanceof SoundboardError && error.code === SoundboardErrorCodes.UNKNOWN_SOUND) alreadyDeleted++;
			else {
				unfinished.push(String(entry.sound_id));
				Logger.error(
					{error, userId: String(userId), soundId: String(entry.sound_id)},
					'Soundboard account sound deletion failed',
				);
			}
		}
	}
	if (quietFrom !== null) {
		const delay = quietFrom + ACCOUNT_PLAY_QUIET_MS - getSoundboardDeps().now();
		if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
	}
	const suggestions = new SoundboardSuggestionRepository();
	const guilds = new Set<bigint>();
	for (const index of await suggestions.listIndexForUser(userId)) {
		guilds.add(index.guild_id);
		try {
			const sound = await repo.getSound(index.sound_id);
			if (sound?.approval === 'pending' && sound.state === 'pending') {
				await withdrawSuggestionAsSystem(index.sound_id, index.guild_id, userId);
			} else if (sound || isIndexRowExpired(index, getSoundboardDeps().now())) {
				await suggestions.deleteIndex(userId, index.sound_id);
			} else {
				unfinished.push(String(index.sound_id));
			}
		} catch (error) {
			unfinished.push(String(index.sound_id));
			Logger.error(
				{error, userId: String(userId), soundId: String(index.sound_id)},
				'Soundboard suggestion deletion failed',
			);
		}
	}
	const {kv} = getSoundboardDeps();
	for (const guildId of guilds) await kv.dropQuotaScope(memberSuggestionQuotaScope(guildId, userId));
	await kv.dropQuotaScope(personalQuotaScope(userId));
	await kv.dropQuotaScope(favoritesQuotaScope(userId));
	await deleteSoundboardUserData(userId);
	await kv.dropUserRevision(String(userId));
	await kv.dropRecentPlays(String(userId));
	if (unfinished.length) {
		Logger.error({userId: String(userId), soundIds: unfinished}, 'Soundboard account deletion left unfinished sounds');
		throw new Error('Soundboard account deletion left unfinished sounds');
	}
	Logger.info({userId: String(userId), soundsDeleted, alreadyDeleted}, 'Soundboard account data deleted');
	return {soundsDeleted, alreadyDeleted};
}
export async function settleIfAccountClosed(userId: bigint): Promise<boolean> {
	const user = await getUserRepository().findUnique(createUserID(userId));
	if (user && !isAccountClosed(user)) return false;
	await ensureSettle(userId);
	try {
		await cleanSoundboardAccount(userId);
	} catch (error) {
		Logger.error({error, userId: String(userId)}, 'Soundboard late account cleanup failed');
	}
	return true;
}
export async function runAccountSettlePass(_now: Date): Promise<{settled: number; pending: number; errors: number}> {
	let settled = 0,
		pending = 0,
		errors = 0,
		after: bigint | null = null;
	for (;;) {
		const rows = await repo.listAccountSettles(500, after);
		if (!rows.length) break;
		for (const row of rows) {
			after = row.user_id;
			const started = getSoundboardDeps().now();
			try {
				await cleanSoundboardAccount(row.user_id);
				if (started >= row.settle_after.getTime()) {
					await repo.deleteAccountSettle(row.user_id);
					settled++;
				} else pending++;
			} catch (error) {
				errors++;
				Logger.error(
					{error, userId: String(row.user_id), attempts: row.attempts + 1},
					'Soundboard account settle failed',
				);
				await repo.recordAccountSettleFailure(row.user_id, String(error).slice(0, 500)).catch((writeError) => {
					Logger.error({error: writeError, userId: String(row.user_id)}, 'Soundboard settle failure not recorded');
				});
			}
		}
		if (rows.length < 500) break;
	}
	return {settled, pending, errors};
}
