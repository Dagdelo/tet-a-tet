// SPDX-License-Identifier: AGPL-3.0-or-later
import {createUserID} from '@app/api/BrandedTypes';
import {getUserRepository} from '@app/api/middleware/ServiceSingletons';
import {SOUNDBOARD_DM_PIN_SCOPE} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardSoundRef} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import {openAccountWriteFence} from './SoundboardAccountDeletion';
import {pinLockKey} from './SoundboardKeys';
import {SoundboardReferenceRepository} from './SoundboardReferenceRepository';
import {isPinStale} from './SoundboardReferences';
import {SoundboardRepository} from './SoundboardRepository';
import {getSoundboardDeps} from './SoundboardServices';
import type {TetatetSoundRow} from './SoundboardTables';
import {lockSoundboardReference, publishUserState} from './SoundboardUserStateService';

export function legacyPinsForScope({
	legacy,
	scope,
	userId,
	sounds,
	memberGuildIds,
	favoriteIds,
}: {
	legacy: Array<SoundboardSoundRef | null>;
	scope: string;
	userId: string;
	sounds: ReadonlyMap<string, TetatetSoundRow | null>;
	memberGuildIds: ReadonlySet<string>;
	favoriteIds: ReadonlySet<string>;
}): Array<SoundboardSoundRef> {
	return legacy.flatMap<SoundboardSoundRef>((ref) => {
		if (!ref) return [];
		const sound = sounds.get(ref.id) ?? null;
		if (!sound || isPinStale({ref, sound, scope: String(sound.owner_id), userId, memberGuildIds, favoriteIds}))
			return [];
		if (sound.owner_kind === 'user') return [{kind: 'personal' as const, id: ref.id}];
		if (scope === String(sound.owner_id)) return [{kind: 'community' as const, id: ref.id}];
		return favoriteIds.has(ref.id) ? [{kind: 'favorite' as const, id: ref.id}] : [];
	});
}
export async function ensurePinsMigrated(userId: bigint): Promise<void> {
	const refs = new SoundboardReferenceRepository();
	const done = (s: Awaited<ReturnType<typeof refs.getUserSettings>>) =>
		s.pinsMigratedAt !== null && s.pinsMigratedHash === s.legacyPinsHash;
	if (done(await refs.getUserSettings(userId))) return;
	const fence = await openAccountWriteFence(userId);
	const changed = await lockSoundboardReference(pinLockKey(String(userId)), async () => {
		const settings = await refs.getUserSettings(userId);
		if (done(settings)) return false;
		const [favorites, memberIds, existing] = await Promise.all([
			refs.listFavorites(userId),
			getUserRepository().getUserGuildIds(createUserID(userId)),
			refs.listScopePins(userId),
		]);
		const memberGuildIds = new Set(memberIds.map(String));
		const favoriteIds = new Set(favorites.map((f) => String(f.sound_id)));
		const repo = new SoundboardRepository();
		const ids = new Set(settings.legacyPins.flatMap((p) => (p ? [p.id] : [])));
		const sounds = new Map(
			await Promise.all([...ids].map(async (id) => [id, await repo.getSound(BigInt(id))] as const)),
		);
		const old = new Map(existing.map((row) => [row.scope, row]));
		const scopes = [SOUNDBOARD_DM_PIN_SCOPE, ...memberGuildIds];
		const actions: Array<() => Promise<unknown>> = [];
		for (const scope of scopes) {
			const slots = legacyPinsForScope({
				legacy: settings.legacyPins,
				scope,
				userId: String(userId),
				sounds,
				memberGuildIds,
				favoriteIds,
			});
			const row = old.get(scope);
			if (slots.length && (settings.pinsMigratedAt !== null || !row))
				actions.push(() =>
					refs.putScopePins(userId, scope, slots, row?.version ?? 0, new Date(getSoundboardDeps().now())),
				);
			else if (!slots.length && row && settings.pinsMigratedAt !== null)
				actions.push(() => refs.deleteScopePins(userId, scope));
			old.delete(scope);
		}
		if (settings.pinsMigratedAt !== null)
			for (const row of old.values()) actions.push(() => refs.deleteScopePins(userId, row.scope));
		for (let i = 0; i < actions.length; i += 8) {
			fence.assertFresh();
			const batch = await Promise.allSettled(actions.slice(i, i + 8).map((action) => action()));
			const failure = batch.find((result) => result.status === 'rejected');
			if (failure?.status === 'rejected') throw failure.reason;
		}
		fence.assertFresh();
		await refs.markPinsMigrated(userId, settings.legacyPinsHash, new Date(getSoundboardDeps().now()));
		return actions.length > 0;
	});
	if (changed) await publishUserState(userId);
}
