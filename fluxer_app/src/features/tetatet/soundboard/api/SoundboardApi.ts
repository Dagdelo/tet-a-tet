// SPDX-License-Identifier: AGPL-3.0-or-later

import {http} from '@app/features/platform/transport/RestTransport';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import type {ReportResponse} from '@fluxer/schema/src/domains/report/ReportSchemas';
import type {
	SoundboardBlocksResponse,
	SoundboardGuildSoundListResponse,
	SoundboardGuildSoundUpdateRequest,
	SoundboardMeResponse,
	SoundboardPickerResponse,
	SoundboardPinScope,
	SoundboardPinsUpdateResponse,
	SoundboardPlayRequest,
	SoundboardPlayResponse,
	SoundboardPolicy,
	SoundboardPolicyUpdateRequest,
	SoundboardReportRequest,
	SoundboardReportTarget,
	SoundboardSoundCreateRequest,
	SoundboardSoundEntry,
	SoundboardSoundRef,
	SoundboardSoundUpdateRequest,
	SoundboardUserState,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {
	SoundboardSuggestionApproveRequest,
	SoundboardSuggestionCreateRequest,
	SoundboardSuggestionEntry,
	SoundboardSuggestionListResponse,
	SoundboardSuggestionRejectRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';

const ME_PATH = '/tetatet/soundboard/@me';
const SOUNDS_PATH = '/tetatet/soundboard/@me/sounds';

export interface SoundboardError {
	code: string | null;
	status: number | null;
	retryAfter?: number;
	scope?: string;
}

export function toSoundboardError(error: unknown): SoundboardError {
	if (typeof error !== 'object' || error === null) {
		return {code: null, status: null};
	}
	const {status, body} = error as {status?: unknown; body?: unknown};
	const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
	const code = record && typeof record.code === 'string' ? record.code : null;
	const result: SoundboardError = {code, status: typeof status === 'number' ? status : null};
	if (record && typeof record.retry_after === 'number' && Number.isFinite(record.retry_after)) {
		result.retryAfter = record.retry_after;
	}
	if (record && typeof record.scope === 'string') {
		result.scope = record.scope;
	}
	return result;
}

async function timed<T extends {server_time: number}>(request: () => Promise<{body: T}>): Promise<T> {
	const t0 = Date.now();
	const response = await request();
	const t1 = Date.now();
	SoundboardServerClock.sample(response.body.server_time, t0, t1);
	return response.body;
}

export function fetchSoundboardMe(): Promise<SoundboardMeResponse> {
	return timed(() => http.get<SoundboardMeResponse>(ME_PATH));
}

export async function uploadSoundboardSound(req: SoundboardSoundCreateRequest): Promise<SoundboardSoundEntry> {
	const response = await http.post<SoundboardSoundEntry>(SOUNDS_PATH, {body: req});
	return response.body;
}

export async function updateSoundboardSound(
	id: string,
	req: SoundboardSoundUpdateRequest,
): Promise<SoundboardSoundEntry> {
	const response = await http.patch<SoundboardSoundEntry>(`${SOUNDS_PATH}/${id}`, {body: req});
	return response.body;
}

export async function deleteSoundboardSound(id: string): Promise<void> {
	await http.delete(`${SOUNDS_PATH}/${id}`);
}

const guildPath = (guildId: string) => `/tetatet/soundboard/guilds/${guildId}`;

export function fetchGuildSounds(guildId: string): Promise<SoundboardGuildSoundListResponse> {
	return timed(() => http.get<SoundboardGuildSoundListResponse>(`${guildPath(guildId)}/sounds`));
}

export async function uploadGuildSound(
	guildId: string,
	req: SoundboardSoundCreateRequest,
): Promise<SoundboardSoundEntry> {
	const response = await http.post<SoundboardSoundEntry>(`${guildPath(guildId)}/sounds`, {body: req});
	return response.body;
}

export async function updateGuildSound(
	guildId: string,
	soundId: string,
	req: SoundboardGuildSoundUpdateRequest,
): Promise<SoundboardSoundEntry> {
	const response = await http.patch<SoundboardSoundEntry>(`${guildPath(guildId)}/sounds/${soundId}`, {body: req});
	return response.body;
}

export async function deleteGuildSound(guildId: string, soundId: string): Promise<void> {
	await http.delete(`${guildPath(guildId)}/sounds/${soundId}`);
}

export async function fetchGuildPolicy(guildId: string): Promise<SoundboardPolicy> {
	const response = await http.get<SoundboardPolicy>(`${guildPath(guildId)}/policy`);
	return response.body;
}

export async function updateGuildPolicy(
	guildId: string,
	req: SoundboardPolicyUpdateRequest,
): Promise<SoundboardPolicy> {
	const response = await http.patch<SoundboardPolicy>(`${guildPath(guildId)}/policy`, {body: req});
	return response.body;
}

export async function suggestGuildSound(
	guildId: string,
	req: Omit<SoundboardSuggestionCreateRequest, 'channel_id'> & {channel_id: string},
): Promise<SoundboardSuggestionEntry> {
	const response = await http.post<SoundboardSuggestionEntry>(`${guildPath(guildId)}/suggestions`, {body: req});
	return response.body;
}

export function fetchGuildSuggestions(guildId: string): Promise<SoundboardSuggestionListResponse> {
	return timed(() => http.get<SoundboardSuggestionListResponse>(`${guildPath(guildId)}/suggestions`));
}

export function fetchMyGuildSuggestions(guildId: string): Promise<SoundboardSuggestionListResponse> {
	return timed(() => http.get<SoundboardSuggestionListResponse>(`${guildPath(guildId)}/suggestions/@me`));
}

export async function approveGuildSuggestion(
	guildId: string,
	soundId: string,
	req: SoundboardSuggestionApproveRequest = {},
): Promise<SoundboardSoundEntry> {
	const response = await http.post<SoundboardSoundEntry>(`${guildPath(guildId)}/suggestions/${soundId}/approve`, {
		body: req,
	});
	return response.body;
}

export async function rejectGuildSuggestion(
	guildId: string,
	soundId: string,
	req: SoundboardSuggestionRejectRequest = {},
): Promise<void> {
	await http.post(`${guildPath(guildId)}/suggestions/${soundId}/reject`, {body: req});
}

export async function withdrawGuildSuggestion(guildId: string, soundId: string): Promise<SoundboardSuggestionEntry> {
	const response = await http.delete<SoundboardSuggestionEntry>(`${guildPath(guildId)}/suggestions/${soundId}`);
	return response.body;
}

export function fetchSoundboardPicker(channelId: string): Promise<SoundboardPickerResponse> {
	return timed(() => http.get<SoundboardPickerResponse>(`/tetatet/soundboard/channels/${channelId}/picker`));
}

export function postSoundboardPlay(channelId: string, req: SoundboardPlayRequest): Promise<SoundboardPlayResponse> {
	return timed(() => http.post<SoundboardPlayResponse>(`/tetatet/soundboard/channels/${channelId}/plays`, {body: req}));
}

const FAVORITES_PATH = '/tetatet/soundboard/@me/favorites';

export async function addSoundboardFavorite(soundId: string): Promise<SoundboardUserState> {
	const response = await http.put<SoundboardUserState>(`${FAVORITES_PATH}/${soundId}`);
	return response.body;
}

export async function removeSoundboardFavorite(soundId: string): Promise<SoundboardUserState> {
	const response = await http.delete<SoundboardUserState>(`${FAVORITES_PATH}/${soundId}`);
	return response.body;
}

export async function setSoundboardPins(
	scope: SoundboardPinScope,
	slots: Array<SoundboardSoundRef | null>,
): Promise<SoundboardPinsUpdateResponse> {
	const response = await http.put<SoundboardPinsUpdateResponse>('/tetatet/soundboard/@me/pins', {
		body: {scope, slots},
	});
	return response.body;
}

export async function updateSoundboardSettings(req: {volume: number}): Promise<SoundboardUserState> {
	const response = await http.patch<SoundboardUserState>('/tetatet/soundboard/@me/settings', {body: req});
	return response.body;
}

export function fetchGuildSoundBlocks(guildId: string): Promise<SoundboardBlocksResponse> {
	return timed(() => http.get<SoundboardBlocksResponse>(`${guildPath(guildId)}/blocks`));
}

export async function blockGuildSound(guildId: string, soundId: string): Promise<void> {
	await http.put(`${guildPath(guildId)}/blocks/${soundId}`);
}

export async function unblockGuildSound(guildId: string, soundId: string): Promise<void> {
	await http.delete(`${guildPath(guildId)}/blocks/${soundId}`);
}

export async function fetchSoundboardReportTarget(
	soundId: string,
	channelId?: string,
): Promise<SoundboardReportTarget> {
	const path = `/tetatet/soundboard/sounds/${soundId}/report-target`;
	const response = await http.get<SoundboardReportTarget>(
		path,
		channelId ? {query: {channel_id: channelId}} : undefined,
	);
	return response.body;
}

export async function reportSoundboardSound(soundId: string, body: SoundboardReportRequest): Promise<ReportResponse> {
	const response = await http.post<ReportResponse>(`/tetatet/soundboard/sounds/${soundId}/report`, {body});
	return response.body;
}
