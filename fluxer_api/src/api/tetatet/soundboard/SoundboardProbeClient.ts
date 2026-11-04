// SPDX-License-Identifier: AGPL-3.0-or-later
import {Config} from '@app/api/Config';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {SoundboardError} from './SoundboardErrors';
// Resolves to null only when the proxy decoded nothing. A full queue, a 503, a timeout or a transport failure rejects
// with SOUNDBOARD_UNAVAILABLE, so capacity problems never count as decode failures.
export type SoundboardProbe = (base64: string) => Promise<number | null>;
const QUEUE_WAIT_MS = 2500;
const FETCH_TIMEOUT_MS = 2500;
let active = 0;
const waiters: Array<() => void> = [];
const unavailable = () => new SoundboardError(SoundboardErrorCodes.UNAVAILABLE, 503);
async function acquire(): Promise<boolean> {
	if (active < 2) {
		active++;
		return true;
	}
	return new Promise((resolve) => {
		const ready = () => {
			clearTimeout(timer);
			resolve(true);
		};
		const timer = setTimeout(() => {
			const index = waiters.indexOf(ready);
			if (index !== -1) waiters.splice(index, 1);
			resolve(false);
		}, QUEUE_WAIT_MS);
		waiters.push(ready);
	});
}
function release(): void {
	const next = waiters.shift();
	if (next) next();
	else active--;
}
export const probeSoundboard: SoundboardProbe = async (base64) => {
	if (!(await acquire())) throw unavailable();
	let result: unknown;
	try {
		const response = await fetch(
			`http://${Config.mediaProxy.host}:${Config.mediaProxy.port}/_tetatet_soundboard/probe`,
			{
				method: 'POST',
				headers: {'Content-Type': 'application/json', Authorization: `Bearer ${Config.mediaProxy.secretKey}`},
				body: JSON.stringify({base64}),
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			},
		);
		if (!response.ok) throw unavailable();
		result = await response.json();
	} catch {
		throw unavailable();
	} finally {
		release();
	}
	if (typeof result !== 'object' || result === null || !('duration_seconds' in result)) throw unavailable();
	const duration = result.duration_seconds;
	if (duration === null) return null;
	if (typeof duration === 'number' && Number.isFinite(duration)) return duration;
	throw unavailable();
};
