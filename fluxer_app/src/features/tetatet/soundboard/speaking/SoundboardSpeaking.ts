// SPDX-License-Identifier: AGPL-3.0-or-later

import {ResettableStates} from '@app/features/app/state/ResettableStates';
import {observable, runInAction} from 'mobx';

// Display-only "is speaking" signal for audio the app plays on a user's behalf: soundboard clips, and the
// joiner's own entrance sound in their own view. The voice speaking resolver ORs it in, so the avatar ring
// shows while the sound is heard. Nothing here touches the real speaking state (LiveKit, voice activity,
// routing, the server).
//
// Every begin() returns its own end function. Plays from one user overlap by count, so the ring stays on
// until the last one ends. clear() drops every play at once (call leave, reconnect) and cancels the timers
// of beginFor(); an end function from a cleared play does nothing. Soundboard plays use no timer: they end
// when the audio source ends.

export type EndSpeaking = () => void;

class SoundboardSpeaking {
	private readonly active = new Map<symbol, string>();
	private clears = 0;
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	private readonly counts = observable.map<string, number>({}, {deep: false});
	private readonly versionBox = observable.box(0);

	get version(): number {
		return this.versionBox.get();
	}

	isSpeaking(userId: string | null | undefined): boolean {
		if (!userId) return false;
		return (this.counts.get(userId) ?? 0) > 0;
	}

	begin(userId: string): EndSpeaking {
		const token = Symbol(userId);
		runInAction(() => {
			this.active.set(token, userId);
			this.counts.set(userId, (this.counts.get(userId) ?? 0) + 1);
			this.versionBox.set(this.versionBox.get() + 1);
		});
		return () => this.end(token);
	}

	// For a sound this client does not hear (the joiner's own entrance sound), where no audio source reports
	// an end. The timer belongs to the call: clear() cancels it.
	beginFor(userId: string, durationMs: number): void {
		const end = this.begin(userId);
		const timer = setTimeout(
			() => {
				this.timers.delete(timer);
				end();
			},
			Math.max(0, durationMs),
		);
		this.timers.add(timer);
	}

	private end(token: symbol): void {
		const userId = this.active.get(token);
		if (userId === undefined) return;
		runInAction(() => {
			this.active.delete(token);
			const next = (this.counts.get(userId) ?? 1) - 1;
			if (next > 0) this.counts.set(userId, next);
			else this.counts.delete(userId);
			this.versionBox.set(this.versionBox.get() + 1);
		});
	}

	// Moves on every clear(), so an async caller can tell that the call ended or reconnected while it waited.
	get generation(): number {
		return this.clears;
	}

	clear(): void {
		this.clears += 1;
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
		if (this.active.size === 0) return;
		runInAction(() => {
			this.active.clear();
			this.counts.clear();
			this.versionBox.set(this.versionBox.get() + 1);
		});
	}
}

const soundboardSpeaking = new SoundboardSpeaking();

ResettableStates.register(soundboardSpeaking, () => soundboardSpeaking.clear());

export interface SpeakingPlayCallbacks {
	onStarted: () => void;
	onEnded: () => void;
}

// Start and end callbacks for one play. The engine calls them when its source really starts and ends.
export function trackSpeakingPlay(userId: string): SpeakingPlayCallbacks {
	let end: EndSpeaking | null = null;
	return {
		onStarted: () => {
			end?.();
			end = soundboardSpeaking.begin(userId);
		},
		onEnded: () => {
			end?.();
			end = null;
		},
	};
}

export default soundboardSpeaking;
