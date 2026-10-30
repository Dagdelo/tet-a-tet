// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	CallViewOpeners,
	focusesPanel,
	PanelFocusRequest,
	PanelStack,
	PlayerVisibility,
	resolveCallViewAction,
} from '@app/features/tetatet/watch_party/WatchPartyCallView';
import {CaptionsController, type CaptionsEvent} from '@app/features/tetatet/watch_party/WatchPartyCaptions';
import {DuckingDecider, remoteSpeakers, VolumeDucker} from '@app/features/tetatet/watch_party/WatchPartyDucking';
import {PlayerState, type WatchPartyPlayer} from '@app/features/tetatet/watch_party/WatchPartyPlayer';
import WatchPartyPrefs from '@app/features/tetatet/watch_party/WatchPartyPrefs';
import {
	createSid,
	decodeMessage,
	encodeForSend,
	SenderRateLimiter,
} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {
	type FollowerStatus,
	type FullSessionView,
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
	full: FullSessionView;
}

const IDLE_FULL: FullSessionView = {
	hostCaps: [],
	queue: [],
	autoplay: false,
	requests: [],
	requesterStatus: 'idle',
	requesterResult: null,
	holding: false,
	waitingFor: [],
	excludedFromHold: false,
	waitForEveryone: true,
	addResult: null,
	needsPlayTap: false,
	canPlayNext: false,
	olderMembers: [],
};

const IDLE_VIEW: WatchPartyView = {
	role: 'idle',
	followerStatus: 'pending',
	sid: null,
	host: null,
	localIdentity: null,
	videoId: null,
	members: [],
	full: IDLE_FULL,
};

export interface PanelRegistration {
	id: number;
	dispose: () => void;
}

function randomBytes(length: number): Uint8Array {
	return crypto.getRandomValues(new Uint8Array(length));
}

function prefersReducedMotion(): boolean {
	return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

class WatchPartyRuntime {
	availability: WatchPartyAvailability = 'none';
	view: WatchPartyView = IDLE_VIEW;
	playerError: number | null = null;
	playerReady = false;
	mountedPanels = 0;
	playerOwner: number | null = null;
	// The captions module calls aren't there; the setting applies to the next player.
	captionsNeedNewPlayer = false;
	guildId: string | null = null;
	channelId: string | null = null;

	private readonly session = new WatchPartySession({now: () => Date.now(), createSid: () => createSid(randomBytes)});
	private readonly limiter = new SenderRateLimiter();
	private readonly hostLoop = new HostLoop();
	private readonly followerLoop = new FollowerLoop();
	private readonly decider = new DuckingDecider();
	private readonly ducker = new VolumeDucker();
	private readonly captions = new CaptionsController();
	private readonly visibility = new PlayerVisibility();
	private readonly panels = new PanelStack();
	private readonly panelElements = new Map<number, HTMLElement>();
	private transport: WatchPartyTransport | null = null;
	private player: WatchPartyPlayer | null = null;
	private speakers = new Set<string>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private queueTimer: ReturnType<typeof setTimeout> | null = null;
	private lastFollowerTick = 0;
	private keepSessionOnConnect = false;
	private started = false;
	private readonly loggedVersionSenders = new Set<string>();
	private readonly callViewOpeners = new CallViewOpeners();
	private readonly mountedCallViews = new Map<string, number>();
	private readonly panelFocus = new PanelFocusRequest();
	private pausedOffscreen = false;
	private wasHolding = false;
	private lastPlayerVideoId: string | null = null;
	private captionsLanguage = 'en';

	constructor() {
		makeObservable<WatchPartyRuntime, 'publish'>(this, {
			availability: observable,
			view: observableRef,
			playerError: observable,
			playerReady: observable,
			mountedPanels: observable,
			playerOwner: observable,
			captionsNeedNewPlayer: observable,
			guildId: observable,
			channelId: observable,
			publish: action,
		});
	}

	ensureStarted(): void {
		if (this.started || typeof window === 'undefined') return;
		this.started = true;
		this.session.setWaitForEveryone(WatchPartyPrefs.waitForEveryone);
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
		this.afterHostVideoChange(out, videoId, startSeconds);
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

	// Host, after autoplay was blocked: the user's own start, inside the tap.
	playHere(): void {
		const player = this.player;
		if (!player || this.view.role !== 'host') return;
		player.play();
	}

	addToQueue(videoId: string, startSeconds: number): void {
		this.send(this.session.addToQueue(videoId, startSeconds));
		this.scheduleQueueFlush();
		this.publish();
	}

	clearAddResult(): void {
		this.session.clearAddResult();
		this.publish();
	}

	// Returns the item's new index, for the "Moved to N of M" announcement.
	moveInQueue(videoId: string, delta: number): number | null {
		const result = this.session.moveInQueue(videoId, delta);
		if (!result) return null;
		this.send(result.out);
		this.scheduleQueueFlush();
		this.publish();
		return result.index;
	}

	removeFromQueue(videoId: string): void {
		this.send(this.session.removeFromQueue(videoId));
		this.scheduleQueueFlush();
		this.publish();
	}

	playFromQueue(videoId: string): void {
		const result = this.session.playFromQueue(videoId);
		if (!result) return;
		this.afterHostVideoChange(result.out, videoId, result.start);
	}

	// "Play next" is a tap, so the host's player may start right away.
	playNext(): void {
		this.applyAdvance(true);
	}

	setAutoplay(enabled: boolean): void {
		this.send(this.session.setAutoplay(enabled));
		this.scheduleQueueFlush();
		this.publish();
	}

	requestControl(): void {
		this.send(this.session.requestControl());
		this.publish();
	}

	acceptControlRequest(identity: string): void {
		this.send(this.session.acceptControlRequest(identity));
		this.followerLoop.reset();
		this.publish();
	}

	declineControlRequest(identity: string): void {
		this.send(this.session.declineControlRequest(identity));
		this.publish();
	}

	setWaitForEveryone(enabled: boolean): void {
		WatchPartyPrefs.setWaitForEveryone(enabled);
		this.session.setWaitForEveryone(enabled);
		this.publish();
	}

	continueWithoutWaiting(): void {
		this.send(this.session.continueWithoutWaiting());
		this.afterHoldChange(Date.now());
		this.publish();
	}

	setCaptionsEnabled(enabled: boolean): void {
		WatchPartyPrefs.setCaptionsEnabled(enabled);
		this.applyCaptions('toggle');
	}

	setCaptionsLanguage(language: string): void {
		this.captionsLanguage = language;
	}

	get captionsLanguageCode(): string {
		return this.captionsLanguage;
	}

	// Player lifecycle, driven by the panel that owns the player.

	attachPlayer(player: WatchPartyPlayer): void {
		this.player = player;
		this.hostLoop.reset();
		this.followerLoop.reset();
		this.ducker.forget();
		this.pausedOffscreen = false;
		this.lastPlayerVideoId = player.getVideoId();
		runInAction(() => {
			this.playerReady = true;
		});
		this.applyDucking(Date.now());
		this.applyCaptions('ready');
		const now = Date.now();
		if (document.hidden) {
			this.pauseForHidden();
			return;
		}
		const timeline = this.session.timeline;
		if (this.session.role === 'host' && timeline && (timeline.playing || player.getVideoId() !== timeline.videoId)) {
			// The panel opened while the timeline plays: catch up, as a follower tick would.
			this.hostLoop.syncPlayer(player, timeline, now, this.visibility.canStart);
			return;
		}
		this.runFollowerTick(now);
	}

	detachPlayer(player: WatchPartyPlayer): void {
		if (this.player !== player) return;
		this.player = null;
		this.ducker.forget();
		this.send(this.session.observePlayer(null));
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
		const outcome = this.followerLoop.onPlayerState(state, player.getCurrentTime(), timeline, now, {
			hold: this.session.holding,
		});
		this.applyOutcome(outcome);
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
		if (this.view.role === 'host') {
			this.send(this.session.autoplayBlocked());
			this.hostLoop.command(Date.now());
			this.publish();
			return;
		}
		if (this.view.role !== 'follower') return;
		this.session.markPending();
		this.publish();
	}

	onApiChange(): void {
		this.applyCaptions('api-change');
	}

	// Panels and the player box

	// Every mounted panel goes on a stack, and only the newest owns the player. The owner is
	// known before the panel creates any iframe.
	registerPanel(element: HTMLElement): PanelRegistration {
		const id = this.panels.push();
		this.panelElements.set(id, element);
		this.publishPanels();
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
		return {
			id,
			dispose: () => {
				if (frame !== null) cancelAnimationFrame(frame);
				this.panels.remove(id);
				this.panelElements.delete(id);
				this.publishPanels();
			},
		};
	}

	// "Watch here": the old owner's player is destroyed when its panel re-renders, then this
	// panel creates one.
	claimPlayer(id: number): void {
		if (this.panels.claim(id)) this.publishPanels();
	}

	// How much of the owner's player box is on screen, from its IntersectionObserver.
	setPlayerVisibility(ratio: number): void {
		const couldStart = this.visibility.canStart;
		this.visibility.update(ratio, Date.now());
		if (!couldStart && this.visibility.canStart) this.onBackInView();
	}

	resetPlayerVisibility(): void {
		this.visibility.reset();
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
		const panelElement = this.ownerElement;
		const action = resolveCallViewAction({
			panelMounted: panelElement !== null,
			callViewMounted: channelId !== null && this.mountedCallViews.has(channelId),
			canOpen: open !== null,
		});
		if (action === 'scroll') {
			panelElement?.scrollIntoView({block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth'});
			return true;
		}
		if (action === 'none') return false;
		if (focusesPanel(action)) this.panelFocus.request(Date.now());
		if (action === 'wait') return true;
		if (!open) return false;
		open();
		return true;
	}

	setDuckingEnabled(enabled: boolean): void {
		WatchPartyPrefs.setDuckingEnabled(enabled);
		this.applyDucking(Date.now());
	}

	private get ownerElement(): HTMLElement | null {
		const owner = this.panels.owner;
		return owner === null ? null : (this.panelElements.get(owner) ?? null);
	}

	private publishPanels(): void {
		runInAction(() => {
			this.mountedPanels = this.panels.size;
			this.playerOwner = this.panels.owner;
		});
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
		if (decoded.message.type === 'state' || decoded.message.type === 'host') {
			const now = Date.now();
			this.enterHoldIfStarted(now);
			this.runFollowerTick(now);
		}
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
		if (this.queueTimer) clearTimeout(this.queueTimer);
		this.queueTimer = null;
	}

	// Queue edits within QUEUE_SEND_MIN_MS go out together; this sends the rest when the
	// window closes instead of at the next poll.
	private scheduleQueueFlush(): void {
		if (this.queueTimer) return;
		this.queueTimer = setTimeout(() => {
			this.queueTimer = null;
			this.runSessionTick(Date.now());
			this.publish();
		}, 260);
	}

	private onTimer(): void {
		if (this.session.role === 'idle') {
			this.applyDucking(Date.now());
			return;
		}
		const now = Date.now();
		this.checkOffscreen(now);
		this.noteVideoChange();
		const role = this.session.role;
		if (role === 'host') this.runHostSample(now);
		this.send(this.session.observePlayer(this.bufferSample(now)));
		this.runSessionTick(now);
		if (role === 'host') this.applyAdvance(false);
		if (now - this.lastFollowerTick >= FOLLOWER_TICK_MS) this.runFollowerTick(now);
		this.applyDucking(now);
		this.publish();
	}

	private runSessionTick(now: number): void {
		this.send(this.session.tick({hostPlayerTime: this.hostPlayerTime()}));
		this.afterHoldChange(now);
	}

	// The host's player counts only while it is on screen; otherwise the timeline is the clock.
	private get activePlayer(): WatchPartyPlayer | null {
		if (!this.player || document.hidden || !this.visibility.canStart) return null;
		return this.player;
	}

	private hostPlayerTime(): number | null {
		const player = this.activePlayer;
		if (!player || this.session.role !== 'host') return null;
		const time = player.getCurrentTime();
		return Number.isFinite(time) ? time : null;
	}

	private bufferSample(now: number) {
		const player = this.activePlayer;
		if (!player) return null;
		return {
			state: player.getPlayerState(),
			current: player.getCurrentTime(),
			duration: player.getDuration(),
			loadedFraction: player.getVideoLoadedFraction(),
			now,
		};
	}

	private runHostSample(now: number): void {
		const player = this.activePlayer;
		const timeline = this.session.timeline;
		if (!player || !timeline || this.session.role !== 'host') return;
		if (this.session.hostNeedsPlayTap && player.getPlayerState() !== PlayerState.PLAYING) return;
		this.session.noteDuration(player.getDuration());
		const sample = this.hostLoop.sample(player, timeline, now);
		if (!sample) return;
		this.send(this.session.applyHostSample(sample));
		// A hold the host ended itself (play, pause, seek) needs no player command.
		this.wasHolding = this.session.holding;
	}

	private runFollowerTick(now: number): void {
		const player = this.activePlayer;
		const timeline = this.session.timeline;
		if (!player || !timeline || this.session.role !== 'follower') return;
		if (this.session.followerStatus === 'pending' && player.getVideoId() !== timeline.videoId) {
			player.cueVideo(timeline.videoId, expectedPosition(timeline, now));
			return;
		}
		if (this.session.followerStatus !== 'synced') return;
		this.lastFollowerTick = now;
		this.applyOutcome(this.followerLoop.tick(player, timeline, now, {hold: this.session.holding}));
	}

	// Follower: a state with the hold just arrived. Pause at its position right away, even
	// while the player buffers.
	private enterHoldIfStarted(now: number): void {
		const holding = this.session.holding;
		const started = holding && !this.wasHolding;
		this.wasHolding = holding;
		const player = this.activePlayer;
		const position = this.session.holdPosition;
		if (!started || !player || position === null || this.session.role !== 'follower') return;
		if (this.session.followerStatus !== 'synced') return;
		this.followerLoop.enterHold(player, position, now);
	}

	// Host: a hold started or ended in the session's tick or by "Continue without them".
	private afterHoldChange(now: number): void {
		const holding = this.session.holding;
		const changed = holding !== this.wasHolding;
		this.wasHolding = holding;
		const player = this.activePlayer;
		const timeline = this.session.timeline;
		if (!changed || !player || !timeline || this.session.role !== 'host') return;
		if (holding) {
			player.pause();
			this.hostLoop.command(now);
		} else if (timeline.playing) {
			this.hostLoop.syncPlayer(player, timeline, now, this.visibility.canStart);
		}
	}

	private applyAdvance(force: boolean): void {
		const player = this.player;
		const onScreen = player !== null && !document.hidden;
		// With no player on screen the timeline still advances and nothing plays here.
		const canStart = !onScreen || this.visibility.canStart;
		const advance = this.session.takeAdvance(canStart, force);
		if (!advance) return;
		this.send(advance.out);
		this.hostLoop.reset();
		if (player && onScreen) {
			player.loadVideo(advance.videoId, advance.start);
			this.hostLoop.command(Date.now());
		}
		runInAction(() => {
			this.playerError = null;
		});
		this.publish();
	}

	private afterHostVideoChange(out: Array<Outgoing>, videoId: string, startSeconds: number): void {
		this.send(out);
		this.hostLoop.reset();
		if (this.player) this.hostLoop.changeVideo(this.player, videoId, startSeconds, Date.now());
		runInAction(() => {
			this.playerError = null;
		});
		this.publish();
	}

	private applyOutcome(outcome: FollowerOutcome): void {
		if (outcome === 'resync') {
			this.runFollowerTick(Date.now());
			return;
		}
		if (outcome === 'detached') this.session.detach();
		else if (outcome === 'pending') this.session.markPending();
		else return;
		this.send(this.session.observePlayer(null));
		this.publish();
	}

	private applyDucking(now: number): void {
		const enabled = WatchPartyPrefs.duckingEnabled && this.session.role !== 'idle';
		const {target} = this.decider.update(this.speakers, enabled, now);
		if (this.player) this.ducker.apply(this.player, target);
	}

	private noteVideoChange(): void {
		const videoId = this.player?.getVideoId() ?? null;
		if (videoId === this.lastPlayerVideoId) return;
		this.lastPlayerVideoId = videoId;
		if (videoId !== null) this.applyCaptions('video');
	}

	private applyCaptions(event: CaptionsEvent): void {
		const player = this.player;
		if (!this.captions.shouldApply(event) || !player) return;
		const enabled = WatchPartyPrefs.captionsEnabled;
		// Off only needs doing when the person turns it off; on a new video YouTube's own
		// default stays.
		if (!enabled && event !== 'toggle') return;
		const applied = player.setCaptions(enabled, this.captionsLanguage);
		runInAction(() => {
			this.captionsNeedNewPlayer = !applied;
		});
	}

	// Hidden page and off-screen player: never play from a player the user can't see.

	private readonly onVisibilityChange = (): void => {
		if (document.hidden) {
			this.pauseForHidden();
			return;
		}
		this.onBackInView();
	};

	private checkOffscreen(now: number): void {
		if (this.pausedOffscreen || !this.player || !this.visibility.isHidden(now)) return;
		this.pausedOffscreen = true;
		this.pauseForHidden();
	}

	private onBackInView(): void {
		this.pausedOffscreen = false;
		const player = this.player;
		const timeline = this.session.timeline;
		if (!player || !timeline || document.hidden || !this.visibility.canStart) return;
		const now = Date.now();
		if (this.session.role === 'host') {
			this.hostLoop.syncPlayer(player, timeline, now, true);
			return;
		}
		this.runFollowerTick(now);
	}

	private pauseForHidden(): void {
		const player = this.player;
		if (!player || this.session.role === 'idle') return;
		const now = Date.now();
		this.send(this.session.observePlayer(null));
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
		for (const {message, to} of out) {
			const bytes = encodeForSend(message);
			if (bytes) transport.send(bytes, to);
			else logger.warn('Watch party message too large to send', message.type);
		}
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
					full: session.fullView,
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
