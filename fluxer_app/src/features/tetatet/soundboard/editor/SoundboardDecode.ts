// SPDX-License-Identifier: AGPL-3.0-or-later

import type {SoundboardSource} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {resolveAudioContextConstructor} from '@app/features/voice/engine/VoiceSharedAudioContext';

export const SOUNDBOARD_MAX_SOURCE_BYTES = 10 * 1024 * 1024;

type AudioContextConstructorLike = new () => AudioContext;

export type SoundboardDecodeErrorReason = 'too_large' | 'unsupported' | 'decode';

export class SoundboardDecodeError extends Error {
	readonly reason: SoundboardDecodeErrorReason;

	constructor(reason: SoundboardDecodeErrorReason, cause?: unknown) {
		super(`Soundboard decode failed: ${reason}`, {cause});
		this.name = 'SoundboardDecodeError';
		this.reason = reason;
	}
}

export async function decodeSoundboardSource(
	file: File,
	ctor: AudioContextConstructorLike | null = resolveAudioContextConstructor(),
): Promise<SoundboardSource> {
	if (file.size > SOUNDBOARD_MAX_SOURCE_BYTES) {
		throw new SoundboardDecodeError('too_large');
	}
	if (!ctor) {
		throw new SoundboardDecodeError('unsupported');
	}
	const ctx = new ctor();
	try {
		const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
		const channels: Array<Float32Array> = [];
		for (let c = 0; c < decoded.numberOfChannels; c++) {
			channels.push(new Float32Array(decoded.getChannelData(c)));
		}
		return {sampleRate: decoded.sampleRate, channels};
	} catch (error) {
		throw new SoundboardDecodeError('decode', error);
	} finally {
		void ctx.close().catch(() => {});
	}
}
