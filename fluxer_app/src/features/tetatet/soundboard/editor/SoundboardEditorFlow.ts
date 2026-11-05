// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	type SoundboardError,
	suggestGuildSound,
	toSoundboardError,
	uploadGuildSound,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {SOUNDBOARD_LIMITER_THRESHOLD} from '@app/features/tetatet/soundboard/editor/SoundboardDsp';
import {SoundboardDecodeError} from '@app/features/tetatet/soundboard/editor/SoundboardFileValidation';
import {liveGainRatio, peakOf} from '@app/features/tetatet/soundboard/editor/SoundboardPlayhead';
import type {
	RenderedSoundboardClip,
	RenderSoundboardClipOptions,
	SoundboardSource,
} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {SoundboardRenderError} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {
	SOUNDBOARD_COMMUNITY_MAX_SOUNDS_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_MAX_COMMUNITY_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_MAX_MEMBER_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTION_NOT_NEEDED_ERROR_DESCRIPTOR,
	SOUNDBOARD_SUGGESTIONS_DISABLED_ERROR_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardGuildSounds from '@app/features/tetatet/soundboard/state/SoundboardGuildSounds';
import SoundboardSuggestions from '@app/features/tetatet/soundboard/state/SoundboardSuggestions';
import {
	SOUNDBOARD_EMOJI_MAX_LENGTH,
	SOUNDBOARD_MAX_DURATION_MS,
	SOUNDBOARD_MIN_DURATION_MS,
	SOUNDBOARD_NAME_MAX_LENGTH,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {
	SoundboardSoundCreateRequest,
	SoundboardSoundEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {SoundboardSuggestionEntry} from '@fluxer/schema/src/domains/tetatet/SoundboardSuggestionSchemas';
import type {MessageDescriptor} from '@lingui/core';

export type SoundboardEditorState = 'idle' | 'decoding' | 'ready' | 'saving' | 'error';

export type SoundboardEditorErrorKey =
	| 'unreadable'
	| 'not_audio'
	| 'too_large'
	| 'empty'
	| 'silent'
	| 'duration'
	| 'max_sounds'
	| 'permission'
	| 'save_failed';

export interface SoundboardPreviewPlayer {
	play(blob: Blob): Promise<void>;
	stop(): void;
	/** Scales the playing clip by a linear factor without restarting it. */
	setGainRatio(ratio: number): void;
	/** Seconds played since the clip started, read from the audio clock, or null when nothing is playing. */
	getElapsedSeconds(): number | null;
	dispose(): void;
}

export interface SoundboardEditorDeps {
	decode: (file: File) => Promise<SoundboardSource>;
	render: (options: RenderSoundboardClipOptions) => Promise<RenderedSoundboardClip>;
	upload: (req: SoundboardSoundCreateRequest) => Promise<SoundboardSoundEntry>;
	library: {add: (entry: SoundboardSoundEntry) => void};
	createPreviewPlayer: () => SoundboardPreviewPlayer;
	quotaMessage?: MessageDescriptor;
	permissionMessage?: MessageDescriptor;
	/** Overrides the quota or permission message for a specific server error. */
	errorMessage?: (error: SoundboardError) => MessageDescriptor | undefined;
}

export type SoundboardEditorGuildDeps = Pick<
	SoundboardEditorDeps,
	'upload' | 'library' | 'quotaMessage' | 'permissionMessage' | 'errorMessage'
>;

export function createGuildEditorDeps(guildId: string): SoundboardEditorGuildDeps {
	return {
		upload: (req) => uploadGuildSound(guildId, req),
		library: {add: (entry) => SoundboardGuildSounds.upsert(guildId, entry)},
		quotaMessage: SOUNDBOARD_COMMUNITY_MAX_SOUNDS_DESCRIPTOR,
		permissionMessage: SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
	};
}

export function createSuggestionEditorDeps(guildId: string, channelId: string): SoundboardEditorGuildDeps {
	let lastSent: SoundboardSuggestionEntry | null = null;
	return {
		upload: async (req) => {
			const sent = await suggestGuildSound(guildId, {...req, channel_id: channelId});
			lastSent = sent;
			return sent.sound;
		},
		library: {
			add: (entry) => {
				const sent = lastSent?.sound.id === entry.id ? lastSent : null;
				SoundboardSuggestions.addMine(
					guildId,
					sent ?? {
						sound: entry,
						status: 'pending',
						suggested_at: new Date().toISOString(),
						reviewed_by: null,
						reviewed_at: null,
						reason: null,
					},
				);
			},
		},
		quotaMessage: SOUNDBOARD_SUGGESTION_MAX_MEMBER_ERROR_DESCRIPTOR,
		permissionMessage: SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
		errorMessage: ({code, scope}) => {
			switch (code) {
				case SoundboardErrorCodes.MAX_SUGGESTIONS:
					return scope === 'community'
						? SOUNDBOARD_SUGGESTION_MAX_COMMUNITY_ERROR_DESCRIPTOR
						: SOUNDBOARD_SUGGESTION_MAX_MEMBER_ERROR_DESCRIPTOR;
				case SoundboardErrorCodes.SUGGESTIONS_DISABLED:
					return SOUNDBOARD_SUGGESTIONS_DISABLED_ERROR_DESCRIPTOR;
				case SoundboardErrorCodes.SUGGESTION_NOT_NEEDED:
					return SOUNDBOARD_SUGGESTION_NOT_NEEDED_ERROR_DESCRIPTOR;
				default:
					return undefined;
			}
		},
	};
}

export interface SoundboardEditorSnapshot {
	state: SoundboardEditorState;
	errorKey: SoundboardEditorErrorKey | null;
	errorMessage: MessageDescriptor | null;
	source: SoundboardSource | null;
	fileName: string | null;
	startSeconds: number;
	endSeconds: number;
	gainDb: number;
	name: string;
	emoji: string;
	previewing: boolean;
	saved: boolean;
}

const MAX_SELECTION_SECONDS = SOUNDBOARD_MAX_DURATION_MS / 1000;
const MIN_SELECTION_SECONDS = SOUNDBOARD_MIN_DURATION_MS / 1000;
const SELECTION_EPSILON = 0.001;

function decodeErrorKey(error: unknown): SoundboardEditorErrorKey {
	if (error instanceof SoundboardDecodeError) {
		switch (error.reason) {
			case 'too_large':
			case 'not_audio':
			case 'empty':
			case 'silent':
				return error.reason;
			default:
				return 'unreadable';
		}
	}
	return 'unreadable';
}

export function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

export class SoundboardEditorFlow {
	private snapshot: SoundboardEditorSnapshot = {
		state: 'idle',
		errorKey: null,
		errorMessage: null,
		source: null,
		fileName: null,
		startSeconds: 0,
		endSeconds: 0,
		gainDb: 0,
		name: '',
		emoji: '',
		previewing: false,
		saved: false,
	};
	private readonly listeners = new Set<() => void>();
	private player: SoundboardPreviewPlayer | null = null;
	private disposed = false;
	private selectToken = 0;
	private cache: {key: string; clip: RenderedSoundboardClip} | null = null;
	private busyToken: number | null = null;
	private opCounter = 0;
	private playCounter = 0;
	private playing: {gainDb: number; peak: number} | null = null;
	private lastError: SoundboardError | null = null;

	constructor(private readonly deps: SoundboardEditorDeps) {}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	getSnapshot = (): SoundboardEditorSnapshot => this.snapshot;

	private update(patch: Partial<SoundboardEditorSnapshot>): void {
		const next = {...this.snapshot, ...patch};
		if ('errorKey' in patch) next.errorMessage = this.messageFor(next.errorKey);
		this.snapshot = next;
		for (const listener of this.listeners) listener();
	}

	async selectFile(file: File): Promise<void> {
		const token = ++this.selectToken;
		this.stopPreview();
		this.cache = null;
		this.busyToken = null;
		this.update({state: 'decoding', errorKey: null, source: null, fileName: file.name, previewing: false});
		let source: SoundboardSource;
		try {
			source = await this.deps.decode(file);
		} catch (error) {
			if (this.disposed || token !== this.selectToken) return;
			this.update({state: 'error', errorKey: decodeErrorKey(error)});
			return;
		}
		if (this.disposed || token !== this.selectToken) return;
		const duration = (source.channels[0]?.length ?? 0) / source.sampleRate;
		this.update({
			state: 'ready',
			source,
			startSeconds: 0,
			endSeconds: Math.min(duration, MAX_SELECTION_SECONDS),
		});
	}

	/** A trim change stops a running preview; the next preview starts from the new start. */
	setTrim(startSeconds: number, endSeconds: number): void {
		const source = this.snapshot.source;
		if (!source) return;
		const duration = (source.channels[0]?.length ?? 0) / source.sampleRate;
		const start = Math.min(Math.max(0, startSeconds), duration);
		const end = Math.min(Math.max(start, endSeconds), duration);
		this.stopPreview();
		this.update({startSeconds: start, endSeconds: end, errorKey: null, state: this.readyState()});
	}

	/**
	 * While a preview plays, the clip keeps playing and its output is scaled live by the gain change relative to
	 * the gain it was rendered at. The scale is capped so the peak stays under the limiter ceiling. Save and the
	 * next preview render the exact file at the new gain.
	 */
	setGain(gainDb: number): void {
		const playing = this.playing;
		if (this.snapshot.previewing && playing && this.player) {
			this.player.setGainRatio(liveGainRatio(gainDb - playing.gainDb, playing.peak, SOUNDBOARD_LIMITER_THRESHOLD));
		} else {
			this.stopPreview();
		}
		this.update({gainDb, errorKey: null, state: this.readyState()});
	}

	setName(name: string): void {
		this.update({name});
	}

	setEmoji(emoji: string): void {
		this.update({emoji});
	}

	getPreviewElapsedSeconds(): number | null {
		return this.snapshot.previewing ? (this.player?.getElapsedSeconds() ?? null) : null;
	}

	private readyState(): SoundboardEditorState {
		const {state, source} = this.snapshot;
		if (state === 'error' && source) return 'ready';
		return state;
	}

	private canAct(): boolean {
		const {state, source} = this.snapshot;
		return !this.disposed && this.busyToken === null && source !== null && (state === 'ready' || state === 'error');
	}

	private selectionValid(): boolean {
		const selection = this.snapshot.endSeconds - this.snapshot.startSeconds;
		return (
			selection >= MIN_SELECTION_SECONDS - SELECTION_EPSILON && selection <= MAX_SELECTION_SECONDS + SELECTION_EPSILON
		);
	}

	private currentKey(): string {
		const {startSeconds, endSeconds, gainDb} = this.snapshot;
		return `${this.selectToken}|${startSeconds}|${endSeconds}|${gainDb}`;
	}

	private async renderCurrent(): Promise<{clip: RenderedSoundboardClip; key: string} | null> {
		const {source, startSeconds, endSeconds, gainDb} = this.snapshot;
		const generation = this.selectToken;
		const key = this.currentKey();
		if (this.cache?.key === key) return {clip: this.cache.clip, key};
		const clip = await this.deps.render({source: source!, startSeconds, endSeconds, gainDb});
		if (this.disposed || generation !== this.selectToken) return null;
		this.cache = {key, clip};
		return {clip, key};
	}

	private messageFor(key: SoundboardEditorErrorKey | null): MessageDescriptor | null {
		if (key === 'max_sounds' || key === 'permission') {
			const specific = this.lastError ? this.deps.errorMessage?.(this.lastError) : undefined;
			if (specific) return specific;
		}
		if (key === 'max_sounds') return this.deps.quotaMessage ?? null;
		if (key === 'permission') return this.deps.permissionMessage ?? null;
		return null;
	}

	private errorKeyFor(error: unknown): SoundboardEditorErrorKey {
		this.lastError = null;
		if (error instanceof SoundboardRenderError) return 'duration';
		const parsed = toSoundboardError(error);
		this.lastError = parsed;
		const {code} = parsed;
		if (code === SoundboardErrorCodes.INVALID_AUDIO) return 'unreadable';
		if (code === SoundboardErrorCodes.MAX_SOUNDS || code === SoundboardErrorCodes.MAX_SUGGESTIONS) return 'max_sounds';
		if (
			(code === SoundboardErrorCodes.MISSING_PERMISSION ||
				code === SoundboardErrorCodes.SUGGESTIONS_DISABLED ||
				code === SoundboardErrorCodes.SUGGESTION_NOT_NEEDED) &&
			this.deps.permissionMessage
		) {
			return 'permission';
		}
		return 'save_failed';
	}

	stopPreview(): void {
		this.playCounter++;
		this.playing = null;
		this.player?.stop();
		if (this.snapshot.previewing) this.update({previewing: false});
	}

	async preview(): Promise<void> {
		if (!this.canAct()) return;
		this.stopPreview();
		if (!this.selectionValid()) {
			this.update({state: 'error', errorKey: 'duration'});
			return;
		}
		const op = ++this.opCounter;
		const generation = this.selectToken;
		this.busyToken = op;
		let rendered: {clip: RenderedSoundboardClip; key: string} | null;
		try {
			rendered = await this.renderCurrent();
		} catch (error) {
			if (this.disposed || generation !== this.selectToken) return;
			this.update({state: 'error', errorKey: this.errorKeyFor(error), previewing: false});
			return;
		} finally {
			if (this.busyToken === op) this.busyToken = null;
		}
		if (this.disposed || generation !== this.selectToken || !rendered || rendered.key !== this.currentKey()) return;
		this.player ??= this.deps.createPreviewPlayer();
		const playId = ++this.playCounter;
		this.playing = {gainDb: this.snapshot.gainDb, peak: peakOf(rendered.clip.samples)};
		this.update({errorKey: null, state: 'ready', previewing: true});
		try {
			await this.player.play(rendered.clip.wav);
		} catch (error) {
			if (this.disposed || generation !== this.selectToken || playId !== this.playCounter) return;
			this.playing = null;
			this.update({state: 'error', errorKey: this.errorKeyFor(error), previewing: false});
			return;
		}
		if (!this.disposed && generation === this.selectToken && playId === this.playCounter) {
			this.playing = null;
			this.update({previewing: false});
		}
	}

	async save(): Promise<void> {
		if (!this.canAct()) return;
		const name = this.snapshot.name.trim();
		if (name.length < 1 || name.length > SOUNDBOARD_NAME_MAX_LENGTH) return;
		const emoji = this.snapshot.emoji.trim();
		if (emoji.length > SOUNDBOARD_EMOJI_MAX_LENGTH) return;
		this.stopPreview();
		if (!this.selectionValid()) {
			this.update({state: 'error', errorKey: 'duration'});
			return;
		}
		const op = ++this.opCounter;
		const generation = this.selectToken;
		this.busyToken = op;
		this.update({state: 'saving', errorKey: null, previewing: false});
		try {
			const rendered = await this.renderCurrent();
			if (!rendered || generation !== this.selectToken) return;
			const audio = bytesToBase64(new Uint8Array(await rendered.clip.wav.arrayBuffer()));
			if (this.disposed || generation !== this.selectToken) return;
			const entry = await this.deps.upload({name, ...(emoji ? {emoji} : {}), audio});
			this.deps.library.add(entry);
			if (this.disposed || generation !== this.selectToken) return;
			this.update({state: 'ready', saved: true});
		} catch (error) {
			if (this.disposed || generation !== this.selectToken) return;
			this.update({state: 'error', errorKey: this.errorKeyFor(error)});
		} finally {
			if (this.busyToken === op) this.busyToken = null;
		}
	}

	dispose(): void {
		this.disposed = true;
		this.playCounter++;
		this.player?.stop();
		this.player?.dispose();
		this.player = null;
		this.listeners.clear();
	}
}
