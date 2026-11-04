// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	SOUNDBOARD_BLOCKS_FULL_ERROR_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_SAVE_FAILED_DESCRIPTOR,
	SOUNDBOARD_SOUND_BUSY_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {SoundboardBlocksResponse} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {MessageDescriptor} from '@lingui/core';

export interface SoundboardBlockSource {
	sound_id: string;
	name: string;
	owner_id: string;
}

export type SoundboardBlockErrorOutcome = {kind: 'message'; message: MessageDescriptor} | {kind: 'reload'};

export function applyBlock(
	response: SoundboardBlocksResponse,
	source: SoundboardBlockSource,
	actorId: string,
	nowIso: string,
): SoundboardBlocksResponse {
	const alreadyBlocked = response.blocked.some((entry) => entry.sound_id === source.sound_id);
	return {
		...response,
		blocked: alreadyBlocked
			? response.blocked
			: [
					{
						sound_id: source.sound_id,
						name: source.name,
						owner_id: source.owner_id,
						blocked_by: actorId,
						blocked_at: nowIso,
					},
					...response.blocked,
				],
		recent_external: response.recent_external.map((entry) =>
			entry.sound_id === source.sound_id ? {...entry, blocked: true} : entry,
		),
	};
}

export function applyUnblock(response: SoundboardBlocksResponse, soundId: string): SoundboardBlocksResponse {
	return {
		...response,
		blocked: response.blocked.filter((entry) => entry.sound_id !== soundId),
		recent_external: response.recent_external.map((entry) =>
			entry.sound_id === soundId ? {...entry, blocked: false} : entry,
		),
	};
}

export function blockErrorOutcome(code: string | null | undefined): SoundboardBlockErrorOutcome {
	switch (code) {
		case SoundboardErrorCodes.MAX_BLOCKS:
			return {kind: 'message', message: SOUNDBOARD_BLOCKS_FULL_ERROR_DESCRIPTOR};
		case SoundboardErrorCodes.STATE_BUSY:
			return {kind: 'message', message: SOUNDBOARD_SOUND_BUSY_DESCRIPTOR};
		case SoundboardErrorCodes.MISSING_PERMISSION:
			return {kind: 'message', message: SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR};
		case SoundboardErrorCodes.UNKNOWN_SOUND:
			return {kind: 'reload'};
		default:
			return {kind: 'message', message: SOUNDBOARD_SAVE_FAILED_DESCRIPTOR};
	}
}

export type SoundboardBlocksStatus = 'loading' | 'ready' | 'error';

export interface SoundboardBlocksView {
	guildId: string;
	status: SoundboardBlocksStatus;
	data: SoundboardBlocksResponse | null;
}

export interface SoundboardBlocksApi {
	fetch: (guildId: string) => Promise<SoundboardBlocksResponse>;
	block: (guildId: string, soundId: string) => Promise<void>;
	unblock: (guildId: string, soundId: string) => Promise<void>;
	onLoadError: (error: unknown) => void;
}

export class SoundboardBlocksSync {
	private view: SoundboardBlocksView;
	private loadSeq = 0;
	private writes = 0;

	constructor(
		private readonly api: SoundboardBlocksApi,
		private readonly onChange: (view: SoundboardBlocksView) => void,
		guildId: string,
	) {
		this.view = {guildId, status: 'loading', data: null};
	}

	get current(): SoundboardBlocksView {
		return this.view;
	}

	setGuild(guildId: string): void {
		if (guildId === this.view.guildId) return;
		this.loadSeq++;
		this.set({guildId, status: 'loading', data: null});
	}

	async reload(): Promise<void> {
		const {guildId} = this.view;
		const seq = ++this.loadSeq;
		const writes = this.writes;
		this.set({...this.view, status: 'loading'});
		try {
			const data = await this.api.fetch(guildId);
			if (seq !== this.loadSeq) return;
			if (writes !== this.writes) return this.reload();
			this.set({guildId, status: 'ready', data});
		} catch (error) {
			if (seq !== this.loadSeq) return;
			this.api.onLoadError(error);
			this.set({...this.view, status: 'error'});
		}
	}

	async block(source: SoundboardBlockSource, actorId: string, nowIso: string): Promise<void> {
		const {guildId} = this.view;
		await this.api.block(guildId, source.sound_id);
		this.wrote(guildId, (data) => applyBlock(data, source, actorId, nowIso));
	}

	async unblock(soundId: string): Promise<void> {
		const {guildId} = this.view;
		await this.api.unblock(guildId, soundId);
		this.wrote(guildId, (data) => applyUnblock(data, soundId));
	}

	private wrote(guildId: string, update: (data: SoundboardBlocksResponse) => SoundboardBlocksResponse): void {
		if (guildId !== this.view.guildId) return;
		this.writes++;
		if (this.view.data !== null) this.set({...this.view, data: update(this.view.data)});
	}

	private set(view: SoundboardBlocksView): void {
		this.view = view;
		this.onChange(view);
	}
}
