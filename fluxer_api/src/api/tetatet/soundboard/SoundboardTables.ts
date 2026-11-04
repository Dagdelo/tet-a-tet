// SPDX-License-Identifier: AGPL-3.0-or-later

import {defineTable} from '@app/api/database/CassandraTableDsl';

export interface TetatetSoundRow {
	sound_id: bigint;
	owner_kind: 'user' | 'guild';
	owner_id: bigint;
	creator_id: bigint;
	name: string;
	emoji: string | null;
	hash: string;
	size_bytes: number;
	duration_ms: number;
	sample_rate: number;
	is_default: boolean;
	state: 'live' | 'deleting' | 'deleted';
	created_at: Date;
	updated_at: Date;
	deleted_at: Date | null;
	retain_until: Date | null;
}
export interface TetatetSoundByOwnerRow {
	owner_kind: 'user' | 'guild';
	owner_id: bigint;
	sound_id: bigint;
	name: string;
	hash: string;
	duration_ms: number;
	is_default: boolean;
	state: TetatetSoundRow['state'];
	deleted_at: Date | null;
}
export interface TetatetSoundObjectRefRow {
	hash: string;
	sound_id: bigint;
	retain_until: Date | null;
	pending_since: Date | null;
}
export interface TetatetSoundRetentionRow {
	day: string;
	sound_id: bigint;
	hash: string;
	retain_until: Date;
}
const SOUND_COLUMNS = [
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
] as const satisfies ReadonlyArray<keyof TetatetSoundRow>;
const OWNER_COLUMNS = [
	'owner_kind',
	'owner_id',
	'sound_id',
	'name',
	'hash',
	'duration_ms',
	'is_default',
	'state',
	'deleted_at',
] as const satisfies ReadonlyArray<keyof TetatetSoundByOwnerRow>;
const REF_COLUMNS = ['hash', 'sound_id', 'retain_until', 'pending_since'] as const satisfies ReadonlyArray<
	keyof TetatetSoundObjectRefRow
>;
const RETENTION_COLUMNS = ['day', 'sound_id', 'hash', 'retain_until'] as const satisfies ReadonlyArray<
	keyof TetatetSoundRetentionRow
>;
export const TetatetSound = defineTable<TetatetSoundRow, 'sound_id'>({
	name: 'tetatet_sound',
	columns: SOUND_COLUMNS,
	primaryKey: ['sound_id'],
});
export const TetatetSoundByOwner = defineTable<
	TetatetSoundByOwnerRow,
	'owner_kind' | 'owner_id' | 'sound_id',
	'owner_kind' | 'owner_id'
>({
	name: 'tetatet_sound_by_owner',
	columns: OWNER_COLUMNS,
	primaryKey: ['owner_kind', 'owner_id', 'sound_id'],
	partitionKey: ['owner_kind', 'owner_id'],
});
export const TetatetSoundObjectRef = defineTable<TetatetSoundObjectRefRow, 'hash' | 'sound_id', 'hash'>({
	name: 'tetatet_sound_object_ref',
	columns: REF_COLUMNS,
	primaryKey: ['hash', 'sound_id'],
	partitionKey: ['hash'],
});
export const TetatetSoundRetention = defineTable<TetatetSoundRetentionRow, 'day' | 'sound_id', 'day'>({
	name: 'tetatet_sound_retention',
	columns: RETENTION_COLUMNS,
	primaryKey: ['day', 'sound_id'],
	partitionKey: ['day'],
});

export interface TetatetSoundboardPolicyRow {
	guild_id: bigint;
	cooldown_s: number;
	channel_limit_per_min: number;
	allow_personal: boolean;
	allow_external: boolean;
	updated_at: Date;
	updated_by: bigint | null;
}
const POLICY_COLUMNS = [
	'guild_id',
	'cooldown_s',
	'channel_limit_per_min',
	'allow_personal',
	'allow_external',
	'updated_at',
	'updated_by',
] as const satisfies ReadonlyArray<keyof TetatetSoundboardPolicyRow>;
export const TetatetSoundboardPolicy = defineTable<TetatetSoundboardPolicyRow, 'guild_id'>({
	name: 'tetatet_soundboard_policy',
	columns: POLICY_COLUMNS,
	primaryKey: ['guild_id'],
});

export interface TetatetSoundFavoriteRow {
	user_id: bigint;
	sound_id: bigint;
	guild_id: bigint;
	created_at: Date;
}
export interface TetatetSoundFavoriteBySoundRow {
	sound_id: bigint;
	user_id: bigint;
	created_at: Date;
}
export interface TetatetSoundboardUserRow {
	user_id: bigint;
	pins: string | null;
	volume: number | null;
	updated_at: Date;
}
export interface TetatetSoundBlockRow {
	guild_id: bigint;
	sound_id: bigint;
	owner_id: bigint;
	name: string;
	blocked_by: bigint;
	created_at: Date;
}
const FAVORITE_COLUMNS = ['user_id', 'sound_id', 'guild_id', 'created_at'] as const satisfies ReadonlyArray<
	keyof TetatetSoundFavoriteRow
>;
const FAVORITE_BY_SOUND_COLUMNS = ['sound_id', 'user_id', 'created_at'] as const satisfies ReadonlyArray<
	keyof TetatetSoundFavoriteBySoundRow
>;
const USER_COLUMNS = ['user_id', 'pins', 'volume', 'updated_at'] as const satisfies ReadonlyArray<
	keyof TetatetSoundboardUserRow
>;
const BLOCK_COLUMNS = [
	'guild_id',
	'sound_id',
	'owner_id',
	'name',
	'blocked_by',
	'created_at',
] as const satisfies ReadonlyArray<keyof TetatetSoundBlockRow>;
export const TetatetSoundFavorite = defineTable<TetatetSoundFavoriteRow, 'user_id' | 'sound_id', 'user_id'>({
	name: 'tetatet_sound_favorite',
	columns: FAVORITE_COLUMNS,
	primaryKey: ['user_id', 'sound_id'],
	partitionKey: ['user_id'],
});
export const TetatetSoundFavoriteBySound = defineTable<
	TetatetSoundFavoriteBySoundRow,
	'sound_id' | 'user_id',
	'sound_id'
>({
	name: 'tetatet_sound_favorite_by_sound',
	columns: FAVORITE_BY_SOUND_COLUMNS,
	primaryKey: ['sound_id', 'user_id'],
	partitionKey: ['sound_id'],
});
export const TetatetSoundboardUser = defineTable<TetatetSoundboardUserRow, 'user_id'>({
	name: 'tetatet_soundboard_user',
	columns: USER_COLUMNS,
	primaryKey: ['user_id'],
});
export const TetatetSoundBlock = defineTable<TetatetSoundBlockRow, 'guild_id' | 'sound_id', 'guild_id'>({
	name: 'tetatet_sound_block',
	columns: BLOCK_COLUMNS,
	primaryKey: ['guild_id', 'sound_id'],
	partitionKey: ['guild_id'],
});
