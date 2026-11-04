// SPDX-License-Identifier: AGPL-3.0-or-later

import {http} from '@app/features/platform/transport/RestTransport';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import type {
	SoundboardMeResponse,
	SoundboardPickerResponse,
	SoundboardPlayRequest,
	SoundboardPlayResponse,
	SoundboardSoundCreateRequest,
	SoundboardSoundEntry,
	SoundboardSoundUpdateRequest,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

const ME_PATH = '/tetatet/soundboard/@me';
const SOUNDS_PATH = '/tetatet/soundboard/@me/sounds';

export interface SoundboardError {
	code: string | null;
	status: number | null;
	retryAfter?: number;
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

export function fetchSoundboardPicker(channelId: string): Promise<SoundboardPickerResponse> {
	return timed(() => http.get<SoundboardPickerResponse>(`/tetatet/soundboard/channels/${channelId}/picker`));
}

export function postSoundboardPlay(channelId: string, req: SoundboardPlayRequest): Promise<SoundboardPlayResponse> {
	return timed(() => http.post<SoundboardPlayResponse>(`/tetatet/soundboard/channels/${channelId}/plays`, {body: req}));
}
