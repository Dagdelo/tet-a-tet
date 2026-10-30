// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	CallViewOpeners,
	PanelFocusRequest,
	resolveCallViewAction,
} from '@app/features/tetatet/watch_party/WatchPartyCallView';
import {DuckingDecider, remoteSpeakers, VolumeDucker} from '@app/features/tetatet/watch_party/WatchPartyDucking';
import type {WatchPartyPlayer} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import WatchPartyPrefs from '@app/features/tetatet/watch_party/WatchPartyPrefs';
import {
	createSid,
	decodeMessage,
	encodeMessage,
	SenderRateLimiter,
} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {
	type FollowerStatus,
	type Outgoing,
	type Role,
	WatchPartySession,
} from '@app/features/tetatet/watch_party/WatchPartySession';
import {
	expectedPosition,
	FOLLOWER_TICK_MS,
	FollowerLoop,
	type FollowerOutcome,
	HOST_POLL_MS,
	HostLoop,
} from '@app/features/tetatet/watch_party/WatchPartySync';
import {WatchPartyTransport} from '@app/features/tetatet/watch_party/WatchPartyTransport';
import MediaEngine from '@app/features/voice/engine/MediaEngineFacade';
import {isVoiceMeshRoom} from '@app/features/voice/engine/mesh/VoiceMeshRoom';
import type {Room} from 'livekit-client';
import {
	action,
	compareShallow,
	compareStructural,
	makeObservable,
	observable,
	observableRef,
	reaction,
	runInAction,
} from 'mobx';

const logger = new Logger('WatchPartyRuntime');

export type WatchPartyAvailability = 'available' | 'mesh' | 'unsupported' | 'none';

export interface WatchPartyView {
	role: Role;
	followerStatus: FollowerStatus;
	sid: string | null;
	host: string | null;
	localIdentity: string | null;
	videoId: string | null;
	members: ReadonlyArray<string>;
}

const IDLE_VIEW: WatchPartyView = {
	role: 'idle',
	followerStatus: 'pending',
	sid: null,
	host: null,
	localIdentity: null,
	videoId: null,
	members: [],
};

function randomBytes(length: number): Uint8Array {
	return crypto.getRandomValues(new Uint8Array(length));
}

class WatchPartyRuntime {
	availability: WatchPartyAvailability = 'none';
	view: WatchPartyView = IDLE_VIEW;
	playerError: number | null = null;
	playerReady = false;
	mountedPanels = 0;
	guildId: string | null = null;
	channelId: string | null = null;

	private readonly session = new WatchPartySession({now: () => Date.now(), createSid: () => createSid(randomBytes)});
	private readonly limiter = new SenderRateLimiter();
	private readonly hostLoop = new HostLoop();
	private readonly followerLoop = new FollowerLoop();
	private readonly decider = new DuckingDecider();
	private readonly ducker = new VolumeDucker();
	private transport: WatchPartyTransport | null = null;
	private player: WatchPartyPlayer | null = null;
	private speakers = new Set<string>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private lastFollowerTick = 0;
	private keepSessionOnConnect = false;
	private started = false;
	private readonly loggedVersionSenders = new Set<string>();
	private panelElement: HTMLElement | null = null;
	private readonly callViewOpeners = new CallViewOpeners();
	private readonly mountedCallViews = new Map<string, number>();
	private readonly panelFocus = new PanelFocusRequest();

	constructor() {
		makeObservable<WatchPartyRuntime, 'publish'>(this, {
			availability: observable,
			view: observableRef,
			playerError: observable,
			playerReady: observable,
			mountedPanels: observable,
			guildId: observable,
			channelId: observable,
			publish: action,
		});
	}

	ensureStarted(): void {
		if (this.started || typeof window === 'undefined') return;
		this.started = true;
		reaction(
			() => ({
				room: MediaEngine.room,
				connected: MediaEngine.connected,
				guildId: MediaEngine.guildId,
				channelId: MediaEngine.channelId,
			}),
			({room, connected, guildId, channelId}) => this.onRoomChange(room, connected, guildId, channelId),
			{fireImmediately: true, equals: compareShallow},
		);
		document.addEventListener('visibilitychange', this.onVisibilityChange);
	}

	get hasSession(): boolean {
		return this.view.role !== 'idle';
	}

	get isHost(): boolean {
		return this.view.role === 'host';
	}

	get timelinePosition(): number {
		const timeline = this.session.timeline;
		return timeline ? expectedPosition(timeline, Date.now()) : 0;
	}

	// UI commands

	start(videoId: string, startSeconds: number): void {
		this.send(this.session.start(videoId, startSeconds));
		this.hostLoop.reset();
		this.publish();
	}

	changeVideo(videoId: string, startSeconds: number): void {
		const out = this.session.changeVideo(videoId, startSeconds);
		if (out.length === 0) return;
		this.send(out);
		this.hostLoop.reset();
		if (this.player) this.hostLoop.changeVideo(this.player, videoId, startSeconds, Date.now());
		runInAction(() => {
			this.playerError = null;
		});
		this.publish();
	}

	// Called from the tap handler. Must not await before the player commands.
	join(): void {
		const timeline = this.session.timeline;
		const player = this.player;
		if (!timeline || !player || this.view.role !== 'follower') return;
		this.followerLoop.join(player, timeline, Date.now());
		this.send(this.session.join());
		this.publish();
	}

	syncNow(): void {
		const timeline = this.session.timeline;
		const player = this.player;
		if (!timeline || !player) return;
		this.session.syncNow();
		this.followerLoop.join(player, timeline, Date.now());
		this.publish();
	}

	passControl(identity: string): void {
		this.send(this.session.passControl(identity));
		this.followerLoop.reset();
		this.publish();
	}

	end(): void {
		this.send(this.session.end());
		this.publish();
	}

	// Player lifecycle, driven by the panel.

	attachPlayer(player: WatchPartyPlayer): void {
		this.player = player;
		this.hostLoop.reset();
		this.followerLoop.reset();
		this.ducker.forget();
		runInAction(() => {
			this.playerReady = true;
		});
		this.applyDucking(Date.now());
		if (document.hidden) this.pauseForHidden();
		else this.runFollowerTick(Date.now());
	}

	detachPlayer(player: WatchPartyPlayer): void {
		if (this.player !== player) return;
		this.player = null;
		this.ducker.forget();
		runInAction(() => {
			this.playerReady = false;
		});
	}

	onPlayerStateChange(state: number): void {
		const player = this.player;
		const timeline = this.session.timeline;
		if (!player || !timeline) return;
		const now = Date.now();
		if (this.view.role === 'host') {
			this.runHostSample(now);
			return;
		}
		if (this.view.role !== 'follower' || this.view.followerStatus !== 'synced') return;
		this.applyOutcome(this.followerLoop.onPlayerState(state, player.getCurrentTime(), timeline, now));
	}

	onPlaybackRateChange(): void {
		if (this.view.role === 'host') this.runHostSample(Date.now());
	}

	onPlayerError(code: number): void {
		runInAction(() => {
			this.playerError = code;
		});
	}

	onAutoplayBlocked(): void {
		if (this.view.role !== 'follower') return;
		this.session.markPending();
		this.publish();
	}

	registerPanel(element: HTMLElement): () => void {
		this.panelElement = element;
		runInAction(() => {
			this.mountedPanels += 1;
		});
		if (this.session.role !== 'host' && this.transport?.connected) this.send(this.session.announce());
		let frame: number | null = null;
		if (this.panelFocus.take(Date.now())) {
			frame = requestAnimationFrame(() => {
				frame = null;
				if (!element.isConnected) return;
				element.focus({preventScroll: true});
				element.scrollIntoView({block: 'nearest'});
			});
		}
		return () => {
			if (frame !== null) cancelAnimationFrame(frame);
			if (this.panelElement === element) this.panelElement = null;
			runInAction(() => {
				this.mountedPanels -= 1;
			});
		};
	}

	// The full call view mounts this for its channel, with or without a session.
	registerCallView(channelId: string): () => void {
		this.mountedCallViews.set(channelId, (this.mountedCallViews.get(channelId) ?? 0) + 1);
		return () => {
			const count = (this.mountedCallViews.get(channelId) ?? 0) - 1;
			if (count > 0) this.mountedCallViews.set(channelId, count);
			else this.mountedCallViews.delete(channelId);
		};
	}

	// The compact view hands over the callback its corner fullscreen button uses.
	registerCallViewOpener(channelId: string, open: () => void): () => void {
		return this.callViewOpeners.register(channelId, open);
	}

	// Brings the panel on screen: scrolls to it, or switches the compact view to
	// the full call view. Returns false when neither is possible.
	openCallView(): boolean {
		const channelId = this.channelId;
		const open = this.callViewOpeners.get(channelId);
		const action = resolveCallViewAction({
			panelMounted: this.panelElement !== null,
			callViewMounted: channelId !== null && this.mountedCallViews.has(channelId),
			canOpen: open !== null,
		});
		if (action === 'scroll') {
			this.panelElement?.scrollIntoView({block: 'nearest', behavior: 'smooth'});
			return true;
		}
		if (action === 'wait') return true;
		if (action === 'none' || !open) return false;
		this.panelFocus.request(Date.now());
		open();
		return true;
	}

	setDuckingEnabled(enabled: boolean): void {
		WatchPartyPrefs.setDuckingEnabled(enabled);
		this.applyDucking(Date.now());
	}

	// Room binding

	private onRoomChange(room: Room | null, connected: boolean, guildId: string | null, channelId: string | null): void {
		const previous = this.transport;
		if (previous && previous.room === room) {
			runInAction(() => {
				this.guildId = guildId;
				this.channelId = channelId;
			});
			return;
		}
		const sameChannel =
			previous !== null &&
			room !== null &&
			channelId !== null &&
			channelId === this.channelId &&
			guildId === this.guildId;
		const mesh = room !== null && isVoiceMeshRoom(room);
		this.unbindTransport(sameChannel && !mesh);
		runInAction(() => {
			this.guildId = guildId;
			this.channelId = channelId;
			if (!room) this.availability = connected ? 'unsupported' : 'none';
			else this.availability = mesh ? 'mesh' : 'available';
		});
		if (!room || mesh) {
			this.session.unbind();
			this.publish();
			return;
		}
		this.keepSessionOnConnect = sameChannel;
		const transport = new WatchPartyTransport(room, {
			onConnected: () => this.onConnected(transport),
			onReconnected: () => this.send(this.session.announce()),
			onDisconnected: () => this.onDisconnected(transport),
			onData: (sender, payload) => this.onData(sender, payload),
			onParticipantJoined: (identity) => this.session.participantJoined(identity),
			onParticipantLeft: (identity) => this.onParticipantLeft(identity),
			onActiveSpeakers: (identities) => this.onActiveSpeakers(identities),
		});
		this.transport = transport;
		transport.bind();
	}

	private unbindTransport(keepSession: boolean): void {
		const transport = this.transport;
		if (!transport) return;
		if (!keepSession) {
			this.send(this.session.stepDown());
			this.session.unbind();
			this.limiter.clear();
			this.loggedVersionSenders.clear();
		}
		transport.dispose();
		this.transport = null;
		this.stopTimer();
		this.speakers = new Set();
		this.publish();
	}

	private onConnected(transport: WatchPartyTransport): void {
		if (this.transport !== transport) return;
		this.session.bind(transport.localIdentity, transport.remoteIdentities, this.keepSessionOnConnect);
		this.keepSessionOnConnect = false;
		this.startTimer();
		this.send(this.session.announce());
		this.publish();
	}

	private onDisconnected(transport: WatchPartyTransport): void {
		if (this.transport !== transport) return;
		this.unbindTransport(false);
	}

	private onData(sender: string, payload: Uint8Array): void {
		if (!this.limiter.allow(sender, Date.now())) return;
		const decoded = decodeMessage(payload);
		if (!decoded.ok) {
			if (decoded.reason === 'version' && !this.loggedVersionSenders.has(sender)) {
				this.loggedVersionSenders.add(sender);
				logger.info('Dropping watch party messages with another protocol version from', sender);
			}
			return;
		}
		this.send(this.session.receive(sender, decoded.message));
		this.publish();
		if (decoded.message.type === 'state' || decoded.message.type === 'host') this.runFollowerTick(Date.now());
	}

	private onParticipantLeft(identity: string): void {
		this.limiter.forget(identity);
		this.speakers.delete(identity);
		this.send(this.session.participantLeft(identity));
		this.publish();
	}

	private onActiveSpeakers(identities: Array<string>): void {
		this.speakers = remoteSpeakers(identities, this.session.localIdentity);
		this.applyDucking(Date.now());
	}

	// Loops

	private startTimer(): void {
		if (this.timer) return;
		this.timer = setInterval(() => this.onTimer(), HOST_POLL_MS);
	}

	private stopTimer(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	private onTimer(): void {
		if (this.session.role === 'idle') {
			this.applyDucking(Date.now());
			return;
		}
		const now = Date.now();
		if (this.session.role === 'host') this.runHostSample(now);
		this.send(this.session.tick());
		if (now - this.lastFollowerTick >= FOLLOWER_TICK_MS) this.runFollowerTick(now);
		this.applyDucking(now);
		this.publish();
	}

	private runHostSample(now: number): void {
		const player = this.player;
		const timeline = this.session.timeline;
		if (!player || !timeline || document.hidden || this.session.role !== 'host') return;
		const sample = this.hostLoop.sample(player, timeline, now);
		if (sample) this.send(this.session.applyHostSample(sample));
	}

	private runFollowerTick(now: number): void {
		const player = this.player;
		const timeline = this.session.timeline;
		if (!player || !timeline || document.hidden || this.session.role !== 'follower') return;
		if (this.session.followerStatus === 'pending' && player.getVideoId() !== timeline.videoId) {
			player.cueVideo(timeline.videoId, expectedPosition(timeline, now));
			return;
		}
		if (this.session.followerStatus !== 'synced') return;
		this.lastFollowerTick = now;
		this.applyOutcome(this.followerLoop.tick(player, timeline, now));
	}

	private applyOutcome(outcome: FollowerOutcome): void {
		if (outcome === 'detached') this.session.detach();
		else if (outcome === 'pending') this.session.markPending();
		else return;
		this.publish();
	}

	private applyDucking(now: number): void {
		const enabled = WatchPartyPrefs.duckingEnabled && this.session.role !== 'idle';
		const {target} = this.decider.update(this.speakers, enabled, now);
		if (this.player) this.ducker.apply(this.player, target);
	}

	// Hidden page: never play from a player the user can't see.

	private readonly onVisibilityChange = (): void => {
		if (document.hidden) {
			this.pauseForHidden();
			return;
		}
		const player = this.player;
		const timeline = this.session.timeline;
		if (!player || !timeline) return;
		const now = Date.now();
		if (this.session.role === 'host') {
			player.seekTo(expectedPosition(timeline, now));
			if (timeline.playing) player.play();
			this.hostLoop.command(now);
			return;
		}
		this.runFollowerTick(now);
	};

	private pauseForHidden(): void {
		const player = this.player;
		if (!player || this.session.role === 'idle') return;
		const now = Date.now();
		if (this.session.role === 'host') {
			player.pause();
			this.hostLoop.command(now);
		} else {
			this.followerLoop.pauseForHidden(player, now);
		}
	}

	private send(out: Array<Outgoing>): void {
		const transport = this.transport;
		if (!transport) return;
		for (const {message, to} of out) transport.send(encodeMessage(message), to);
	}

	private publish(): void {
		const session = this.session;
		const view = session.view;
		const next: WatchPartyView = view
			? {
					role: session.role,
					followerStatus: session.followerStatus,
					sid: view.sid,
					host: view.host,
					localIdentity: session.localIdentity,
					videoId: view.timeline.videoId,
					members: view.members,
				}
			: {...IDLE_VIEW, localIdentity: session.localIdentity};
		if (!view && this.playerError !== null) this.playerError = null;
		if (this.view.role !== next.role) {
			this.hostLoop.reset();
			this.followerLoop.reset();
		}
		if (compareStructural(this.view, next)) return;
		this.view = next;
	}
}

const runtime = new WatchPartyRuntime();

export function ensureWatchPartyRuntime(): WatchPartyRuntime {
	runtime.ensureStarted();
	return runtime;
}

export default runtime;
