// SPDX-License-Identifier: AGPL-3.0-or-later

import {applyGainDb, downmixToMono, limitPeaks} from '@app/features/tetatet/soundboard/editor/SoundboardDsp';
import {encodeAudioBufferSliceToWav} from '@app/features/voice/utils/AudioWavEncode';
import {
	SOUNDBOARD_MAX_AUDIO_BYTES,
	SOUNDBOARD_MAX_DURATION_MS,
	SOUNDBOARD_MAX_SAMPLE_RATE,
	SOUNDBOARD_MIN_DURATION_MS,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

const DURATION_EPSILON_MS = 0.001;

export interface SoundboardSource {
	sampleRate: number;
	channels: Array<Float32Array>;
}

export type SoundboardResample = (samples: Float32Array, sourceRate: number) => Promise<Float32Array>;

export interface RenderSoundboardClipOptions {
	source: SoundboardSource;
	startSeconds: number;
	endSeconds: number;
	gainDb: number;
	resample?: SoundboardResample;
}

export interface RenderedSoundboardClip {
	wav: Blob;
	sampleRate: number;
	frameCount: number;
	durationMs: number;
	samples: Float32Array;
}

export type SoundboardRenderErrorReason = 'duration' | 'size';

export class SoundboardRenderError extends Error {
	readonly reason: SoundboardRenderErrorReason;

	constructor(reason: SoundboardRenderErrorReason) {
		super(`Soundboard render rejected: ${reason}`);
		this.name = 'SoundboardRenderError';
		this.reason = reason;
	}
}

function createAudioBufferLike(
	channels: ReadonlyArray<Float32Array>,
	sampleRate: number,
	durationPad: number,
): AudioBuffer {
	const length = channels[0]?.length ?? 0;
	const getChannelData = (channel: number): Float32Array<ArrayBuffer> => {
		const data = channels[channel];
		if (!data) throw new RangeError(`Channel ${channel} is out of range`);
		return data as Float32Array<ArrayBuffer>;
	};
	return {
		sampleRate,
		length,
		// The pad keeps floor(duration * sampleRate) from rounding down to length - 1 in the encoder.
		duration: (length + durationPad) / sampleRate,
		numberOfChannels: channels.length,
		getChannelData,
		copyFromChannel(destination: Float32Array<ArrayBuffer>, channelNumber: number, bufferOffset = 0) {
			destination.set(getChannelData(channelNumber).subarray(bufferOffset, bufferOffset + destination.length));
		},
		copyToChannel(source: Float32Array<ArrayBuffer>, channelNumber: number, bufferOffset = 0) {
			getChannelData(channelNumber).set(source, bufferOffset);
		},
	};
}

export function toEncodableBuffer(samples: Float32Array, sampleRate: number): AudioBuffer {
	return createAudioBufferLike([samples], sampleRate, 0.25);
}

export function toPeaksBuffer(source: SoundboardSource): AudioBuffer {
	return createAudioBufferLike(source.channels, source.sampleRate, 0);
}

async function resampleWithOfflineContext(samples: Float32Array, sourceRate: number): Promise<Float32Array> {
	const length = Math.ceil((samples.length * SOUNDBOARD_MAX_SAMPLE_RATE) / sourceRate);
	const context = new OfflineAudioContext({numberOfChannels: 1, sampleRate: SOUNDBOARD_MAX_SAMPLE_RATE, length});
	const buffer = context.createBuffer(1, samples.length, sourceRate);
	buffer.copyToChannel(new Float32Array(samples), 0);
	const node = context.createBufferSource();
	node.buffer = buffer;
	node.connect(context.destination);
	node.start();
	const rendered = await context.startRendering();
	return new Float32Array(rendered.getChannelData(0));
}

export async function renderSoundboardClip(options: RenderSoundboardClipOptions): Promise<RenderedSoundboardClip> {
	const {source, startSeconds, endSeconds, gainDb} = options;
	const startFrame = Math.floor(startSeconds * source.sampleRate);
	const endFrame = Math.min(Math.floor(endSeconds * source.sampleRate), source.channels[0]?.length ?? 0);
	const selectedFrames = Math.max(0, endFrame - startFrame);
	const selectedMs = (selectedFrames / source.sampleRate) * 1000;
	if (selectedMs < SOUNDBOARD_MIN_DURATION_MS - DURATION_EPSILON_MS) {
		throw new SoundboardRenderError('duration');
	}
	if (selectedMs > SOUNDBOARD_MAX_DURATION_MS + DURATION_EPSILON_MS) {
		throw new SoundboardRenderError('duration');
	}

	const sliced = source.channels.map((channel) => channel.subarray(startFrame, endFrame));
	let samples = downmixToMono(sliced);
	let sampleRate = source.sampleRate;
	if (sampleRate > SOUNDBOARD_MAX_SAMPLE_RATE) {
		const resample = options.resample ?? resampleWithOfflineContext;
		samples = new Float32Array(await resample(samples, sampleRate));
		sampleRate = SOUNDBOARD_MAX_SAMPLE_RATE;
	}
	samples = limitPeaks(applyGainDb(samples, gainDb), sampleRate);

	const frameCount = samples.length;
	const durationMs = (frameCount / sampleRate) * 1000;
	if (
		durationMs < SOUNDBOARD_MIN_DURATION_MS - DURATION_EPSILON_MS ||
		durationMs > SOUNDBOARD_MAX_DURATION_MS + DURATION_EPSILON_MS
	) {
		throw new SoundboardRenderError('duration');
	}

	const buffer = toEncodableBuffer(samples, sampleRate);
	const wav = encodeAudioBufferSliceToWav(buffer, {startSeconds: 0, endSeconds: buffer.duration, downmixToMono: true});
	if (wav.size > SOUNDBOARD_MAX_AUDIO_BYTES) {
		throw new SoundboardRenderError('size');
	}
	return {wav, sampleRate, frameCount, durationMs, samples};
}
