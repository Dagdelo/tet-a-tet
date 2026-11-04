// SPDX-License-Identifier: AGPL-3.0-or-later

import {toSoundboardError, uploadGuildSound} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import type {
	RenderedSoundboardClip,
	RenderSoundboardClipOptions,
	SoundboardSource,
} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {SoundboardRenderError} from '@app/features/tetatet/soundboard/editor/SoundboardRender';
import {
	SOUNDBOARD_COMMUNITY_MAX_SOUNDS_DESCRIPTOR,
	SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import SoundboardGuildSounds from '@app/features/tetatet/soundboard/state/SoundboardGuildSounds';
import {
	SOUNDBOARD_EMOJI_MAX_LENGTH,
	SOUNDBOARD_MAX_DURATION_MS,
	SOUNDBOARD_NAME_MAX_LENGTH,
	SoundboardErrorCodes,
} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {
	SoundboardSoundCreateRequest,
	SoundboardSoundEntry,
} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';
import type {MessageDescriptor} from '@lingui/core';

export type SoundboardEditorState = 'idle' | 'decoding' | 'ready' | 'saving' | 'error';

export type SoundboardEditorErrorKey = 'unreadable' | 'duration' | 'max_sounds' | 'permission' | 'save_failed';

export interface SoundboardPreviewPlayer {
	play(blob: Blob): Promise<void>;
	stop(): void;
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
}

export type SoundboardEditorGuildDeps = Pick<
	SoundboardEditorDeps,
	'upload' | 'library' | 'quotaMessage' | 'permissionMessage'
>;

export function createGuildEditorDeps(guildId: string): SoundboardEditorGuildDeps {
	return {
		upload: (req) => uploadGuildSound(guildId, req),
		library: {add: (entry) => SoundboardGuildSounds.upsert(guildId, entry)},
		quotaMessage: SOUNDBOARD_COMMUNITY_MAX_SOUNDS_DESCRIPTOR,
		permissionMessage: SOUNDBOARD_COMMUNITY_MISSING_PERMISSION_DESCRIPTOR,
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
		} catch {
			if (this.disposed || token !== this.selectToken) return;
			this.update({state: 'error', errorKey: 'unreadable'});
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

	setTrim(startSeconds: number, endSeconds: number): void {
		const source = this.snapshot.source;
		if (!source) return;
		const duration = (source.channels[0]?.length ?? 0) / source.sampleRate;
		const start = Math.min(Math.max(0, startSeconds), duration);
		const end = Math.min(Math.max(start, endSeconds), duration);
		this.stopPreview();
		this.update({startSeconds: start, endSeconds: end, errorKey: null, state: this.readyState()});
	}

	setGain(gainDb: number): void {
		this.stopPreview();
		this.update({gainDb, errorKey: null, state: this.readyState()});
	}

	setName(name: string): void {
		this.update({name});
	}

	setEmoji(emoji: string): void {
		this.update({emoji});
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
		if (key === 'max_sounds') return this.deps.quotaMessage ?? null;
		if (key === 'permission') return this.deps.permissionMessage ?? null;
		return null;
	}

	private errorKeyFor(error: unknown): SoundboardEditorErrorKey {
		if (error instanceof SoundboardRenderError) return 'duration';
		const {code} = toSoundboardError(error);
		if (code === SoundboardErrorCodes.INVALID_AUDIO) return 'unreadable';
		if (code === SoundboardErrorCodes.MAX_SOUNDS) return 'max_sounds';
		if (code === SoundboardErrorCodes.MISSING_PERMISSION && this.deps.permissionMessage) return 'permission';
		return 'save_failed';
	}

	private stopPreview(): void {
		this.player?.stop();
		if (this.snapshot.previewing) this.update({previewing: false});
	}

	async preview(): Promise<void> {
		if (!this.canAct()) return;
		this.stopPreview();
		const op = ++this.opCounter;
		const generation = this.selectToken;
		this.busyToken = op;
		try {
			const rendered = await this.renderCurrent();
			if (this.disposed || generation !== this.selectToken || !rendered || rendered.key !== this.currentKey()) return;
			this.player ??= this.deps.createPreviewPlayer();
			this.update({errorKey: null, state: 'ready', previewing: true});
			await this.player.play(rendered.clip.wav);
		} catch (error) {
			if (this.disposed || generation !== this.selectToken) return;
			this.update({state: 'error', errorKey: this.errorKeyFor(error), previewing: false});
			return;
		} finally {
			if (this.busyToken === op) this.busyToken = null;
		}
		if (!this.disposed && generation === this.selectToken) this.update({previewing: false});
	}

	async save(): Promise<void> {
		if (!this.canAct()) return;
		const name = this.snapshot.name.trim();
		if (name.length < 1 || name.length > SOUNDBOARD_NAME_MAX_LENGTH) return;
		const emoji = this.snapshot.emoji.trim();
		if (emoji.length > SOUNDBOARD_EMOJI_MAX_LENGTH) return;
		this.stopPreview();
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
		this.player?.stop();
		this.player?.dispose();
		this.player = null;
		this.listeners.clear();
	}
}
