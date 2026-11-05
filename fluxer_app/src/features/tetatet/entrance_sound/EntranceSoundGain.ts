// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	applyGainDb,
	downmixToMono,
	limitPeaks,
	SOUNDBOARD_GAIN_MAX_DB,
	SOUNDBOARD_GAIN_MIN_DB,
	SOUNDBOARD_LIMITER_THRESHOLD,
} from '@app/features/tetatet/soundboard/editor/SoundboardDsp';
import {type SoundboardSource, toEncodableBuffer} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {encodeAudioBufferSliceToWav} from '@app/features/voice/utils/AudioWavEncode';

export const ENTRANCE_SOUND_GAIN_MIN_DB = SOUNDBOARD_GAIN_MIN_DB;
export const ENTRANCE_SOUND_GAIN_MAX_DB = SOUNDBOARD_GAIN_MAX_DB;
export const ENTRANCE_SOUND_GAIN_STEP_DB = 0.5;
export const ENTRANCE_SOUND_LIMITER_CEILING = SOUNDBOARD_LIMITER_THRESHOLD;

export function sourceFromAudioBuffer(buffer: AudioBuffer): SoundboardSource {
	const channels: Array<Float32Array> = [];
	for (let c = 0; c < buffer.numberOfChannels; c++) {
		channels.push(buffer.getChannelData(c));
	}
	return {sampleRate: buffer.sampleRate, channels};
}

interface RenderEntranceSoundOptions {
	source: SoundboardSource;
	startSeconds: number;
	endSeconds: number;
	gainDb: number;
}

export interface RenderedEntranceSound {
	wav: Blob;
	samples: Float32Array;
	sampleRate: number;
}

/**
 * Cuts the selection, mixes it to mono, applies the gain, then the -1 dBFS peak limiter, and encodes the WAV.
 * The preview and the saved file both come from here, so they carry the same gain. The sample rate stays the
 * source's: server checks for entrance sounds are unchanged.
 */
export function renderEntranceSoundSlice(options: RenderEntranceSoundOptions): RenderedEntranceSound {
	const {source, startSeconds, endSeconds, gainDb} = options;
	const length = source.channels[0]?.length ?? 0;
	const startFrame = Math.min(length, Math.max(0, Math.floor(startSeconds * source.sampleRate)));
	const endFrame = Math.min(length, Math.max(startFrame, Math.floor(endSeconds * source.sampleRate)));
	const sliced = source.channels.map((channel) => channel.subarray(startFrame, endFrame));
	const samples = limitPeaks(applyGainDb(downmixToMono(sliced), gainDb), source.sampleRate);
	const buffer = toEncodableBuffer(samples, source.sampleRate);
	const wav = encodeAudioBufferSliceToWav(buffer, {startSeconds: 0, endSeconds: buffer.duration, downmixToMono: true});
	return {wav, samples, sampleRate: source.sampleRate};
}
