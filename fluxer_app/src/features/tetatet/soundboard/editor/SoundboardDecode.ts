// SPDX-License-Identifier: AGPL-3.0-or-later

import {downmixToMono} from '@app/features/tetatet/soundboard/editor/SoundboardDsp';
import {
	checkSoundboardFile,
	isSilent,
	SoundboardDecodeError,
} from '@app/features/tetatet/soundboard/editor/SoundboardFileValidation';
import type {SoundboardSource} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {resolveAudioContextConstructor} from '@app/features/voice/engine/VoiceSharedAudioContext';

type AudioContextConstructorLike = new () => AudioContext;

export async function decodeSoundboardSource(
	file: File,
	ctor: AudioContextConstructorLike | null = resolveAudioContextConstructor(),
): Promise<SoundboardSource> {
	const rejection = await checkSoundboardFile(file);
	if (rejection) {
		throw new SoundboardDecodeError(rejection);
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
		if (channels.length === 0 || (channels[0]?.length ?? 0) === 0) {
			throw new SoundboardDecodeError('empty');
		}
		// Silence is judged on the mono mix the clip is saved as, so anti-phase stereo counts as silent.
		if (isSilent([downmixToMono(channels)])) {
			throw new SoundboardDecodeError('silent');
		}
		return {sampleRate: decoded.sampleRate, channels};
	} catch (error) {
		if (error instanceof SoundboardDecodeError) throw error;
		throw new SoundboardDecodeError('decode', error);
	} finally {
		void ctx.close().catch(() => {});
	}
}
