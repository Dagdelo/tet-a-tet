// SPDX-License-Identifier: AGPL-3.0-or-later

import {createGuildID} from '@app/api/BrandedTypes';
import {Logger} from '@app/api/Logger';
import {blockLockKey} from '@app/api/tetatet/soundboard/SoundboardKeys';
import {SoundboardReferenceRepository} from '@app/api/tetatet/soundboard/SoundboardReferenceRepository';
import {SoundboardRepository} from '@app/api/tetatet/soundboard/SoundboardRepository';
import {getSoundboardDeps} from '@app/api/tetatet/soundboard/SoundboardServices';
import {pruneUserReferences} from '@app/api/tetatet/soundboard/SoundboardUserStateService';
import {getWorkerDependencies} from '@app/api/worker/WorkerContext';
import {SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {WorkerTaskHandler} from '@pkgs/worker/src/contracts/WorkerTask';

export async function runPruneSoundboardReferences(_now = new Date()): Promise<void> {
	const {guildRepository} = getWorkerDependencies();
	const {kv} = getSoundboardDeps();
	const refs = new SoundboardReferenceRepository();
	const sounds = new SoundboardRepository();
	const counts = {users: 0, favoritesRemoved: 0, pinsCleared: 0, guilds: 0, blocksRemoved: 0, skipped: 0, errors: 0};
	for (const userId of await refs.listReferenceUserIds()) {
		try {
			counts.users++;
			const result = await pruneUserReferences(userId);
			counts.favoritesRemoved += result.favoritesRemoved;
			counts.pinsCleared += result.pinsCleared;
			if (result.skipped) counts.skipped++;
		} catch (err) {
			counts.errors++;
			Logger.error({err, user_id: String(userId)}, 'Soundboard user reference prune failed');
		}
	}
	for (const guildId of await refs.listBlockGuildIds()) {
		try {
			counts.guilds++;
			const result = await kv.withLock(
				blockLockKey(String(guildId)),
				SOUNDBOARD_REFERENCE_LOCK_TTL_SECONDS,
				async () => {
					const guild = await guildRepository.findUnique(createGuildID(guildId));
					let removed = 0;
					for (const block of await refs.listBlocks(guildId)) {
						const sound = guild ? await sounds.getSound(block.sound_id) : null;
						if (!sound || sound.state === 'deleted') {
							await refs.deleteBlock(guildId, block.sound_id);
							removed++;
						}
					}
					return removed;
				},
			);
			if (result.locked) counts.blocksRemoved += result.value;
			else counts.skipped++;
		} catch (err) {
			counts.errors++;
			Logger.error({err, guild_id: String(guildId)}, 'Soundboard block prune failed');
		}
	}
	Logger.info(counts, 'Pruned soundboard references');
}

const prune: WorkerTaskHandler = async () => {
	await runPruneSoundboardReferences();
};
export default prune;
