// SPDX-License-Identifier: AGPL-3.0-or-later
import {createGuildID, createUserID} from '@app/api/BrandedTypes';
import {getGuildRepository} from '@app/api/middleware/ServiceSingletons';
import type {SoundboardPolicy} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {evaluateSoundPlayability} from './SoundboardPlayability';
import {SoundboardReferenceRepository} from './SoundboardReferenceRepository';
import type {TetatetSoundRow} from './SoundboardTables';

export async function loadPlayabilityInputs(input: {
	sound: TetatetSoundRow | null;
	senderId: bigint;
	guildId: bigint | null;
	policy: SoundboardPolicy | null;
	memberGuildIds?: ReadonlySet<string>;
	favoriteIds?: ReadonlySet<string>;
	blockedIds?: ReadonlySet<string>;
}): Promise<
	Pick<
		Parameters<typeof evaluateSoundPlayability>[0],
		'allowExternal' | 'isFavorite' | 'senderMemberOfOwner' | 'blockedHere'
	>
> {
	const {sound, senderId, guildId, policy} = input;
	if (sound?.owner_kind !== 'guild') return {};
	const refs = new SoundboardReferenceRepository();
	const id = String(sound.sound_id);
	const foreign = guildId === null || sound.owner_id !== guildId;
	const [blockedHere, isFavorite, senderMemberOfOwner] = await Promise.all([
		guildId !== null && (input.blockedIds?.has(id) ?? refs.getBlock(guildId, sound.sound_id).then(Boolean)),
		foreign && (input.favoriteIds?.has(id) ?? refs.getFavorite(senderId, sound.sound_id).then(Boolean)),
		foreign &&
			(input.memberGuildIds?.has(String(sound.owner_id)) ??
				getGuildRepository().getMember(createGuildID(sound.owner_id), createUserID(senderId)).then(Boolean)),
	]);
	return {allowExternal: policy?.allow_external ?? true, blockedHere, isFavorite, senderMemberOfOwner};
}
