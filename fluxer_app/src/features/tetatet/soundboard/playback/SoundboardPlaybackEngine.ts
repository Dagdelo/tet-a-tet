// SPDX-License-Identifier: AGPL-3.0-or-later

import {wrapDesktopLocalResourceURL} from '@app/features/messaging/utils/DesktopResourceUrl';
import {Logger} from '@app/features/platform/utils/AppLogger';
import SoundboardAudioCache from '@app/features/tetatet/soundboard/playback/SoundboardAudioCache';
import {SOUNDBOARD_CLICK_TO_HEAR_DESCRIPTOR} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardServerClock from '@app/features/tetatet/soundboard/state/SoundboardServerClock';
import SoundboardUserState from '@app/features/tetatet/soundboard/state/SoundboardUserState';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import {resolveAudioContextConstructor} from '@app/features/voice/engine/VoiceSharedAudioContext';
import VoiceSettings from '@app/features/voice/state/VoiceSettings';
import {SOUNDBOARD_PLAY_MAX_AGE_MS} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {i18n} from '@lingui/core';

const logger = new Logger('SoundboardPlaybackEngine');

const MAX_LIVE_SOURCES = 4;
const MAX_VOLUME_GAIN = 3;

export type SoundboardPlayResult = 'played' | 'dropped_stale' | 'dropped_error' | 'held';

export interface SoundboardPlayParams {
	hash: string;
	url: string;
	issuedAt: number;
	playId?: string;
	receiveMs?: number;
	isCurrent?: () => boolean;
	onStarted?: () => void;
	// Runs once for a play that started, when its source ends, is stopped, or the engine drops it.
	onEnded?: () => void;
}

interface HeldPlay {
	params: SoundboardPlayParams;
	buffer: Promise<AudioBuffer | null>;
	timer: ReturnType<typeof setTimeout>;
}

function errorName(error: unknown): string | undefined {
	return error instanceof Error ? error.name : undefined;
}

class SoundboardPlaybackEngine {
	private audioContext: AudioContext | null = null;
	private lastAppliedSinkId: string | null = null;
	private liveSources: Array<AudioBufferSourceNode> = [];
	private finishers = new Map<AudioBufferSourceNode, () => void>();
	private pending = new Map<string, Promise<AudioBuffer | null>>();
	private held = new Set<HeldPlay>();
	private gestureCleanup: (() => void) | null = null;
	private holdToastShown = false;

	ensureContext(): AudioContext | null {
		if (typeof window === 'undefined') return null;
		let ctx = this.audioContext;
		if (!ctx || ctx.state === 'closed') {
			const Ctor = resolveAudioContextConstructor();
			if (!Ctor) return null;
			try {
				ctx = new Ctor({latencyHint: 'interactive'});
			} catch (error) {
				logger.warn('Failed to create AudioContext', {error_name: errorName(error)});
				return null;
			}
			this.audioContext = ctx;
			this.lastAppliedSinkId = null;
			this.endAllSources();
		}
		if (ctx.state === 'suspended') {
			this.tryResume(ctx);
			this.installResumeOnUserGesture(ctx);
		} else if (ctx.state === 'running') {
			this.holdToastShown = false;
		}
		return ctx;
	}

	private tryResume(ctx: AudioContext): void {
		let resumed: Promise<void>;
		try {
			resumed = ctx.resume();
		} catch (error) {
			logger.debug('Soundboard AudioContext resume threw', {error_name: errorName(error)});
			return;
		}
		void resumed
			.then(() => {
				if (ctx.state === 'running') this.flushHeld(ctx);
			})
			.catch((error) => {
				logger.debug('Soundboard AudioContext resume rejected', {error_name: errorName(error)});
			});
	}

	private installResumeOnUserGesture(ctx: AudioContext): void {
		if (this.gestureCleanup) return;
		const body = typeof window === 'undefined' ? null : (window.document?.body ?? null);
		if (!body) return;
		const cleanup = (): void => {
			body.removeEventListener('click', handler);
			body.removeEventListener('keydown', handler);
			this.gestureCleanup = null;
		};
		const handler = (): void => {
			cleanup();
			if (ctx.state === 'suspended') {
				this.tryResume(ctx);
				this.installResumeOnUserGesture(ctx);
			}
		};
		body.addEventListener('click', handler);
		body.addEventListener('keydown', handler);
		this.gestureCleanup = cleanup;
	}

	private isStale(issuedAt: number): boolean {
		return SoundboardServerClock.serverNow() - issuedAt >= SOUNDBOARD_PLAY_MAX_AGE_MS;
	}

	private flushHeld(ctx: AudioContext): void {
		this.holdToastShown = false;
		this.gestureCleanup?.();
		const entries = [...this.held];
		this.held.clear();
		for (const entry of entries) {
			clearTimeout(entry.timer);
			if (this.isStale(entry.params.issuedAt)) {
				logger.debug('Held soundboard play expired', {play_id: entry.params.playId});
				continue;
			}
			void entry.buffer.then((buffer) => {
				if (buffer) this.startIfCurrent(ctx, buffer, entry.params);
			});
		}
	}

	private hold(params: SoundboardPlayParams): SoundboardPlayResult {
		if (this.isStale(params.issuedAt)) return 'dropped_stale';
		const remaining = Math.max(0, SOUNDBOARD_PLAY_MAX_AGE_MS - (SoundboardServerClock.serverNow() - params.issuedAt));
		const entry: HeldPlay = {
			params,
			buffer: this.loadBuffer(params.hash, params.url),
			timer: setTimeout(() => {
				this.held.delete(entry);
				logger.debug('Held soundboard play dropped', {play_id: params.playId, reason: 'stale'});
			}, remaining),
		};
		this.held.add(entry);
		if (!this.holdToastShown) {
			this.holdToastShown = true;
			ToastCommands.createToast({type: 'info', children: i18n._(SOUNDBOARD_CLICK_TO_HEAR_DESCRIPTOR)});
		}
		return 'held';
	}

	private loadBuffer(hash: string, url: string): Promise<AudioBuffer | null> {
		const cached = SoundboardAudioCache.getBuffer(hash);
		if (cached) return Promise.resolve(cached);
		const inflight = this.pending.get(hash);
		if (inflight) return inflight;
		const request = this.fetchAndDecode(hash, url).finally(() => {
			this.pending.delete(hash);
		});
		this.pending.set(hash, request);
		return request;
	}

	private async fetchAndDecode(hash: string, url: string): Promise<AudioBuffer | null> {
		const ctx = this.ensureContext();
		if (!ctx) return null;
		let fromCache = false;
		try {
			let bytes = await SoundboardAudioCache.getBytes(hash);
			if (bytes) {
				fromCache = true;
			} else {
				const response = await fetch(wrapDesktopLocalResourceURL(url));
				if (!response.ok) {
					logger.warn('Soundboard fetch failed', {hash, status: response.status});
					return null;
				}
				bytes = await response.arrayBuffer();
			}
			const buffer = await ctx.decodeAudioData(bytes.slice(0));
			SoundboardAudioCache.setBuffer(hash, buffer);
			if (!fromCache) void SoundboardAudioCache.putBytes(hash, bytes);
			return buffer;
		} catch (error) {
			if (fromCache) void SoundboardAudioCache.deleteBytes(hash);
			logger.warn('Soundboard fetch or decode failed', {hash, error_name: errorName(error)});
			return null;
		}
	}

	private applyOutputDevice(ctx: AudioContext): void {
		const deviceId = VoiceSettings.getOutputDeviceId();
		const sinkId = !deviceId || deviceId === 'default' ? '' : deviceId;
		if (sinkId === this.lastAppliedSinkId) return;
		if (sinkId === '' && this.lastAppliedSinkId === null) return;
		const sinkable = ctx as AudioContext & {setSinkId?: (sinkId: string) => Promise<void>};
		if (typeof sinkable.setSinkId !== 'function') return;
		const previous = this.lastAppliedSinkId;
		this.lastAppliedSinkId = sinkId;
		void sinkable.setSinkId(sinkId).catch((error) => {
			this.lastAppliedSinkId = previous;
			logger.debug('Failed to apply output device to soundboard context', {error_name: errorName(error)});
		});
	}

	private endAllSources(): void {
		for (const [source, finish] of [...this.finishers]) {
			try {
				source.stop();
			} catch {
				// Already stopped.
			}
			finish();
		}
		this.liveSources = [];
	}

	private startSource(ctx: AudioContext, buffer: AudioBuffer, params: SoundboardPlayParams): boolean {
		try {
			this.applyOutputDevice(ctx);
			while (this.liveSources.length >= MAX_LIVE_SOURCES) {
				const oldest = this.liveSources.shift();
				try {
					oldest?.stop();
				} catch {
					// Already stopped.
				}
				if (oldest) this.finishers.get(oldest)?.();
			}
			const source = ctx.createBufferSource();
			source.buffer = buffer;
			const gain = ctx.createGain();
			gain.gain.value = Math.max(
				0,
				Math.min(MAX_VOLUME_GAIN, (SoundboardUserState.volume / 100) * (VoiceSettings.getOutputVolume() / 100)),
			);
			source.connect(gain).connect(ctx.destination);
			const finish = (): void => {
				if (!this.finishers.delete(source)) return;
				this.liveSources = this.liveSources.filter((live) => live !== source);
				params.onEnded?.();
			};
			source.onended = () => {
				this.liveSources = this.liveSources.filter((live) => live !== source);
				finish();
			};
			this.liveSources.push(source);
			source.start();
			this.finishers.set(source, finish);
			if (params.playId !== undefined) {
				logger.debug('Soundboard play timing', {
					play_id: params.playId,
					receive_ms: params.receiveMs,
					start_ms: SoundboardServerClock.serverNow(),
				});
			}
			return true;
		} catch (error) {
			logger.warn('Failed to start soundboard source', {hash: params.hash, error_name: errorName(error)});
			this.liveSources = this.liveSources.filter((live) => this.finishers.has(live));
			return false;
		}
	}

	private startIfCurrent(ctx: AudioContext, buffer: AudioBuffer, params: SoundboardPlayParams): SoundboardPlayResult {
		if (params.isCurrent && !params.isCurrent()) {
			logger.debug('Soundboard play dropped', {play_id: params.playId, reason: 'call_changed'});
			return 'dropped_stale';
		}
		if (!this.startSource(ctx, buffer, params)) return 'dropped_error';
		params.onStarted?.();
		return 'played';
	}

	async play(params: SoundboardPlayParams): Promise<SoundboardPlayResult> {
		const ctx = this.ensureContext();
		if (!ctx) return 'dropped_error';
		if (ctx.state === 'suspended') return this.hold(params);
		const buffer = await this.loadBuffer(params.hash, params.url);
		if (!buffer) return 'dropped_error';
		return this.startIfCurrent(ctx, buffer, params);
	}

	prefetch(params: {hash: string; url: string}): void {
		void this.loadBuffer(params.hash, params.url);
	}

	reset(): void {
		for (const entry of this.held) clearTimeout(entry.timer);
		this.held.clear();
		this.gestureCleanup?.();
		this.endAllSources();
		this.pending.clear();
		this.audioContext = null;
		this.lastAppliedSinkId = null;
		this.holdToastShown = false;
	}
}

export default new SoundboardPlaybackEngine();
