// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	ControlRequestDesk,
	ControlRequester,
	type RequesterResult,
	type RequesterStatus,
} from '@app/features/tetatet/watch_party/WatchPartyControlRequests';
import {compareClaims, electHost, isGenWithinStep} from '@app/features/tetatet/watch_party/WatchPartyElection';
import {
	BufferReporter,
	type BufferSample,
	type BufferTransition,
	HOLD_MIN_MS,
	HoldController,
	type HoldEnd,
} from '@app/features/tetatet/watch_party/WatchPartyHold';
import {
	type BufferingMessage,
	type Capability,
	type ControlReplyMessage,
	FULL_CAPS,
	isValidIdentity,
	MAX_GEN,
	MAX_MEMBERS,
	type QueueAddMessage,
	type QueueItem,
	type QueueMessage,
	type QueueNackMessage,
	type QueueNackReason,
	type StateFields,
	type StateMessage,
	userIdOf,
	type WatchPartyMessage,
} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {AutoplayTimer, DurationReader, WatchPartyQueue} from '@app/features/tetatet/watch_party/WatchPartyQueue';
import {
	clampPosition,
	expectedPosition,
	HEARTBEAT_MS,
	type HostSample,
	rebaseTimeline,
	type Timeline,
} from '@app/features/tetatet/watch_party/WatchPartySync';

export const HOST_SILENCE_MS = 15_000;
export const HELLO_REPLY_MIN_MS = 2000;
export const ENDED_SID_TTL_MS = 60_000;
export const MAX_ENDED_SIDS = 256;
export const MAX_JOINED_SIDS = 64;
// How long after an autoplay advance a blocked start still counts as blocking the advance.
export const AUTOPLAY_BLOCKED_WINDOW_MS = 10_000;
const CONFLICT_RESEND_MIN_MS = 1000;
const MAX_KNOWN = MAX_MEMBERS * 4;
// A follower that reported a stall and sees no hold after this long is being left out.
const EXCLUDED_NOTICE_MS = HOLD_MIN_MS + 1000;

export type Role = 'idle' | 'host' | 'follower';
export type FollowerStatus = 'pending' | 'synced' | 'detached';

export interface Outgoing {
	message: WatchPartyMessage;
	to?: string;
}

export interface SessionView {
	sid: string;
	gen: number;
	host: string;
	members: ReadonlyArray<string>;
	timeline: Timeline;
}

// sent: waiting for the host. host-changed: the host changed before the item showed up, so
// the form offers it again. added: it is in the queue. Otherwise the host's nack reason.
export type AddStatus = 'sent' | 'host-changed' | 'added' | QueueNackReason;

export interface AddResult {
	videoId: string;
	start?: number;
	status: AddStatus;
}

export interface FullSessionView {
	hostCaps: ReadonlyArray<Capability>;
	queue: ReadonlyArray<QueueItem>;
	autoplay: boolean;
	requests: ReadonlyArray<string>;
	requesterStatus: RequesterStatus;
	requesterResult: RequesterResult;
	holding: boolean;
	waitingFor: ReadonlyArray<string>;
	excludedFromHold: boolean;
	waitForEveryone: boolean;
	addResult: AddResult | null;
	needsPlayTap: boolean;
	canPlayNext: boolean;
	olderMembers: ReadonlyArray<string>;
}

export interface Advance {
	out: Array<Outgoing>;
	videoId: string;
	start: number;
}

export interface TickInput {
	// Host: its player's position when a player is mounted, visible and sampled. Without one
	// the timeline is the clock.
	hostPlayerTime?: number | null;
}

interface Current {
	sid: string;
	gen: number;
	host: string;
	members: Set<string>;
	// Everyone who has been a member of this sid, including those who dropped out since.
	// Only they may outbid the current host on the same sid.
	known: Set<string>;
	timeline: Timeline;
}

export interface WatchPartySessionOptions {
	now: () => number;
	createSid: () => string;
}

export class WatchPartySession {
	private readonly now: () => number;
	private readonly createSid: () => string;
	private local: string | null = null;
	private readonly present = new Set<string>();
	private readonly departed = new Set<string>();
	private current: Current | null = null;
	private readonly joinedSids = new Set<string>();
	private readonly ended = new Map<string, number>();
	private readonly helloRepliedAt = new Map<string, number>();
	private lastStateAt = 0;
	private lastSentAt = 0;
	private lastConflictResendAt = Number.NEGATIVE_INFINITY;
	// Full phase.
	private readonly queue = new WatchPartyQueue();
	private queueSentFor: {gen: number; host: string} | null = null;
	private readonly desk = new ControlRequestDesk();
	private readonly requester = new ControlRequester();
	private readonly hold = new HoldController();
	private readonly reporter = new BufferReporter();
	private readonly autoplayTimer = new AutoplayTimer();
	private readonly durations = new DurationReader();
	// Caps of the current host, from its own last `state`. null until one arrives.
	private hostCaps: ReadonlySet<Capability> | null = null;
	// Whether each identity's last hello or ack said it runs a Full client.
	private readonly memberIsFull = new Map<string, boolean>();
	// Follower: the hold position while the host holds everyone.
	private followerHold: number | null = null;
	// Who reported a stall in this sid and gen, from `buffering` messages.
	private readonly waitingSeen = new Set<string>();
	private videoEnded = false;
	private advance: {at: number; start: number} | null = null;
	private needsPlayTap = false;
	private addResult: AddResult | null = null;
	role: Role = 'idle';
	followerStatus: FollowerStatus = 'pending';

	constructor(options: WatchPartySessionOptions) {
		this.now = options.now;
		this.createSid = options.createSid;
	}

	get localIdentity(): string | null {
		return this.local;
	}

	get view(): SessionView | null {
		const current = this.current;
		if (!current) return null;
		return {
			sid: current.sid,
			gen: current.gen,
			host: current.host,
			members: [...current.members],
			timeline: current.timeline,
		};
	}

	get timeline(): Timeline | null {
		return this.current?.timeline ?? null;
	}

	get holding(): boolean {
		if (this.role === 'host') return this.hold.holding;
		return this.role === 'follower' && this.followerHold !== null;
	}

	// Host: until the host taps "Play", its stopped player isn't a pause to broadcast.
	get hostNeedsPlayTap(): boolean {
		return this.role === 'host' && this.needsPlayTap;
	}

	get holdPosition(): number | null {
		if (this.role === 'host') return this.hold.position;
		return this.followerHold;
	}

	get fullView(): FullSessionView {
		const now = this.now();
		const isHost = this.role === 'host';
		const caps = isHost ? FULL_CAPS : [...(this.hostCaps ?? [])];
		const showQueue = caps.includes('queue');
		const timeline = this.current?.timeline;
		const members = this.current?.members ?? new Set<string>();
		return {
			hostCaps: caps,
			queue: showQueue ? this.queue.items : [],
			autoplay: showQueue && this.queue.autoplay,
			requests: isHost ? this.desk.requests.map((request) => request.identity) : [],
			requesterStatus: this.requester.status(now),
			requesterResult: this.requester.result,
			holding: this.holding,
			waitingFor: isHost ? this.hold.waitingIdentities : [...this.waitingSeen],
			excludedFromHold:
				this.role === 'follower' &&
				this.reporter.reported &&
				this.followerHold === null &&
				timeline?.playing === true &&
				now - this.reporter.reportedAt >= EXCLUDED_NOTICE_MS,
			waitForEveryone: this.hold.enabled,
			addResult: this.addResult,
			needsPlayTap: isHost && this.needsPlayTap,
			canPlayNext: isHost && this.videoEnded && this.queue.items.length > 0 && !this.autoplayTimer.pending,
			olderMembers: [...members].filter((member) => this.memberIsFull.get(member) === false),
		};
	}

	isPresent(identity: string): boolean {
		return identity === this.local || this.present.has(identity);
	}

	isEnded(sid: string): boolean {
		return this.ended.has(sid);
	}

	// Binds to a room. When `keepSession` is set (a hot-swap within the same channel), the
	// session survives and a changed local identity takes over the old one's place.
	bind(localIdentity: string, remotes: Iterable<string>, keepSession = false): void {
		const previousLocal = this.local;
		this.local = localIdentity;
		this.present.clear();
		for (const identity of remotes) if (isValidIdentity(identity)) this.present.add(identity);
		this.helloRepliedAt.clear();
		if (!keepSession) {
			this.goIdle();
			return;
		}
		const current = this.current;
		if (current && previousLocal && previousLocal !== localIdentity) {
			if (current.members.delete(previousLocal)) {
				current.members.add(localIdentity);
				this.addKnown(current, [localIdentity]);
			}
			if (current.host === previousLocal) current.host = localIdentity;
		}
	}

	// Leaving the room. The session never outlives it; ended sids younger than the TTL stay.
	unbind(): void {
		this.goIdle();
		this.present.clear();
		this.helloRepliedAt.clear();
		const now = this.now();
		for (const [sid, at] of this.ended) if (now - at >= ENDED_SID_TTL_MS) this.ended.delete(sid);
	}

	participantJoined(identity: string): void {
		if (identity !== this.local && isValidIdentity(identity)) this.present.add(identity);
	}

	participantLeft(identity: string): Array<Outgoing> {
		this.present.delete(identity);
		this.helloRepliedAt.delete(identity);
		this.desk.remove(identity, this.now());
		this.hold.remove(identity);
		this.waitingSeen.delete(identity);
		const current = this.current;
		if (!current) return [];
		current.members.delete(identity);
		if (identity !== current.host) {
			return this.role === 'host' ? [this.broadcastState()] : [];
		}
		return this.elect();
	}

	start(videoId: string, startSeconds: number): Array<Outgoing> {
		const local = this.local;
		if (!local || this.current) return [];
		const sid = this.createSid();
		this.current = {
			sid,
			gen: 1,
			host: local,
			members: new Set([local]),
			known: new Set([local]),
			timeline: {videoId, playing: false, position: clampPosition(startSeconds), rate: 1, anchor: this.now()},
		};
		this.rememberJoined(sid);
		this.becomeHost();
		this.departed.clear();
		return [this.broadcastState()];
	}

	changeVideo(videoId: string, startSeconds: number): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host') return [];
		this.endHoldQuietly('cancel');
		this.bumpGen(current);
		current.timeline = {
			videoId,
			playing: false,
			position: clampPosition(startSeconds),
			rate: current.timeline.rate,
			anchor: this.now(),
		};
		this.clearEnd();
		return this.hostBroadcast();
	}

	applyHostSample(sample: HostSample): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host') return [];
		if (sample.timeline.playing) {
			this.needsPlayTap = false;
			this.advance = null;
		}
		if (this.hold.holding) {
			// A paused sample matches the hold; anything else the host did ends it.
			if (sample.timeline.playing) {
				this.finishHold('timeout', this.now());
			} else if (sample.broadcast || sample.videoChanged) {
				this.finishHold('cancel', this.now());
			} else {
				return this.heartbeatIfDue();
			}
		}
		if (sample.videoChanged) {
			this.bumpGen(current);
			this.clearEnd();
		} else if (sample.ended) {
			this.noteEnded();
		} else if (sample.broadcast) {
			this.clearEnd();
		}
		current.timeline = sample.timeline;
		if (sample.broadcast || sample.videoChanged) return this.hostBroadcast();
		return this.heartbeatIfDue();
	}

	// Host, player mounted: the duration it reports, for end detection without a player.
	noteDuration(duration: number): void {
		const timeline = this.current?.timeline;
		if (this.role === 'host' && timeline) this.durations.read(timeline.videoId, duration, this.now());
	}

	// Called about every HOST_POLL_MS: heartbeats, queue sends, request expiry and the hold
	// for the host; the silence check, queue resync and request timeout for followers.
	tick(input: TickInput = {}): Array<Outgoing> {
		const current = this.current;
		if (!current) return [];
		const now = this.now();
		if (this.role === 'host') {
			const out: Array<Outgoing> = [];
			for (const request of this.desk.expire(now)) {
				out.push({message: this.controlReply(current, 'expired'), to: request.identity});
			}
			const hostPlayerTime = input.hostPlayerTime ?? null;
			if (hostPlayerTime === null) this.checkTimelineEnd(current, now);
			const holdOut = this.holdStep(current, now, hostPlayerTime);
			if (holdOut.length > 0) return [...out, ...holdOut];
			if (now - this.lastSentAt >= HEARTBEAT_MS) out.push(...this.hostBroadcast());
			else out.push(...this.flushQueue(current));
			return out;
		}
		const out: Array<Outgoing> = [];
		this.requester.tick(now);
		if (this.hostCaps?.has('queue') && this.queue.wantsResync(now)) out.push(this.hello());
		if (now - this.lastStateAt > HOST_SILENCE_MS && !this.isPresent(current.host)) {
			this.lastStateAt = now;
			return [...out, ...this.elect()];
		}
		return out;
	}

	passControl(to: string): Array<Outgoing> {
		const current = this.current;
		const local = this.local;
		if (!current || !local || this.role !== 'host' || to === local) return [];
		if (!current.members.has(to) || !this.present.has(to) || current.gen >= MAX_GEN) return [];
		const now = this.now();
		const out: Array<Outgoing> = [];
		// The new host takes its queue from its copy, so it gets the latest one first.
		if (this.queue.qrev > 0) out.push({message: this.queue.message(current.sid, current.gen)});
		current.gen += 1;
		current.host = to;
		current.timeline = rebaseTimeline(current.timeline, now);
		this.lastStateAt = now;
		this.stopHosting();
		this.role = 'follower';
		this.followerStatus = 'synced';
		out.push({message: {type: 'host', ...this.stateFields(current)}});
		return out;
	}

	end(): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host') return [];
		const message: WatchPartyMessage = {type: 'end', sid: current.sid, gen: current.gen};
		this.markEnded(current.sid);
		this.goIdle();
		return [{message}];
	}

	// The host leaves without naming anyone, for example when it leaves the call.
	stepDown(): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host') return [];
		const message: WatchPartyMessage = {type: 'orphan', sid: current.sid, gen: current.gen};
		this.goIdle();
		return [{message}];
	}

	join(): Array<Outgoing> {
		const current = this.current;
		const local = this.local;
		if (!current || !local || this.role !== 'follower') return [];
		this.followerStatus = 'synced';
		this.rememberJoined(current.sid);
		if (current.members.size < MAX_MEMBERS) {
			current.members.add(local);
			this.addKnown(current, [local]);
		}
		return [{message: this.ack(current)}];
	}

	detach(): void {
		if (this.role === 'follower' && this.followerStatus === 'synced') this.followerStatus = 'detached';
	}

	syncNow(): void {
		if (this.role === 'follower' && this.followerStatus === 'detached') this.followerStatus = 'synced';
	}

	// The browser refused to play: the next tap has to come from the user.
	markPending(): void {
		if (this.role === 'follower') this.followerStatus = 'pending';
	}

	// After the transport connects or reconnects.
	announce(): Array<Outgoing> {
		if (this.role === 'host') return this.hostBroadcast();
		return [this.hello()];
	}

	// Queue

	addToQueue(videoId: string, start: number): Array<Outgoing> {
		const current = this.current;
		const local = this.local;
		if (!current || !local) return [];
		const startSeconds = Math.max(0, Math.floor(start));
		const item: QueueItem = {videoId, by: userIdOf(local) ?? '0'};
		if (startSeconds > 0) item.start = startSeconds;
		if (this.role === 'host') {
			const result = this.queue.add(item, current.timeline.videoId, this.now(), true);
			this.addResult = {videoId, status: result.ok ? 'added' : result.reason};
			return this.flushQueue(current);
		}
		if (!this.isMember() || !this.hostCaps?.has('queue')) return [];
		this.addResult = {videoId, start: startSeconds, status: 'sent'};
		const message: QueueAddMessage = {type: 'queue-add', sid: current.sid, videoId};
		if (startSeconds > 0) message.start = startSeconds;
		return [{message, to: current.host}];
	}

	clearAddResult(): void {
		this.addResult = null;
	}

	// Returns the item's new index, or null when it can't move.
	moveInQueue(videoId: string, delta: number): {index: number; out: Array<Outgoing>} | null {
		const current = this.current;
		if (!current || this.role !== 'host') return null;
		const index = this.queue.move(videoId, delta);
		return index === null ? null : {index, out: this.flushQueue(current)};
	}

	removeFromQueue(videoId: string): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host' || !this.queue.take(videoId)) return [];
		return this.flushQueue(current);
	}

	// "Play now": the MVP's video change, cued paused, plus taking the item out.
	playFromQueue(videoId: string): {out: Array<Outgoing>; start: number} | null {
		const current = this.current;
		if (!current || this.role !== 'host') return null;
		const item = this.queue.take(videoId);
		if (!item) return null;
		return {out: this.changeVideo(item.videoId, item.start ?? 0), start: item.start ?? 0};
	}

	setAutoplay(enabled: boolean): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host') return [];
		this.queue.setAutoplay(enabled);
		if (!enabled) this.autoplayTimer.cancel();
		return this.flushQueue(current);
	}

	// Host: the next item once the end wait is over. A scripted start, so it waits while the
	// host's player is under half visible (`canStart`). "Play next" passes `force`.
	takeAdvance(canStart: boolean, force = false): Advance | null {
		const current = this.current;
		if (!current || this.role !== 'host') return null;
		const now = this.now();
		if (!force && (!this.autoplayTimer.isDue(now) || !canStart)) return null;
		this.autoplayTimer.cancel();
		const item = this.queue.shift();
		if (!item) return null;
		const start = item.start ?? 0;
		this.endHoldQuietly('cancel');
		this.bumpGen(current);
		current.timeline = {
			videoId: item.videoId,
			playing: true,
			position: start,
			rate: current.timeline.rate,
			anchor: now,
		};
		this.clearEnd();
		this.advance = {at: now, start};
		return {out: this.hostBroadcast(), videoId: item.videoId, start};
	}

	// Host: the browser blocked a start. After an advance the timeline goes back to paused;
	// otherwise (the panel opened while the timeline plays) everyone keeps playing. Either
	// way the panel shows "Play" for the host to tap.
	autoplayBlocked(): Array<Outgoing> {
		const current = this.current;
		const advance = this.advance;
		if (!current || this.role !== 'host') return [];
		if (!advance || this.now() - advance.at > AUTOPLAY_BLOCKED_WINDOW_MS) {
			if (current.timeline.playing) this.needsPlayTap = true;
			return [];
		}
		this.advance = null;
		current.timeline = {...current.timeline, playing: false, position: advance.start, anchor: this.now()};
		this.needsPlayTap = true;
		return this.hostBroadcast();
	}

	// Control requests

	requestControl(): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'follower' || !this.isMember() || !this.hostCaps?.has('control')) return [];
		if (!this.requester.ask(current.host, this.now())) return [];
		return [{message: {type: 'control-request', sid: current.sid, gen: current.gen}, to: current.host}];
	}

	acceptControlRequest(identity: string): Array<Outgoing> {
		if (this.role !== 'host' || !this.desk.has(identity)) return [];
		const out = this.passControl(identity);
		if (out.length > 0) this.desk.clear();
		return out;
	}

	declineControlRequest(identity: string): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host' || !this.desk.decline(identity, this.now())) return [];
		return [{message: this.controlReply(current, 'declined'), to: identity}];
	}

	// Buffering hold

	setWaitForEveryone(enabled: boolean): void {
		this.hold.enabled = enabled;
	}

	// Host: "Continue without them". Same as the timeout.
	continueWithoutWaiting(): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host' || !this.hold.holding) return [];
		return this.endHold(current, 'timeout', this.now());
	}

	// The local player's state about once a tick, or null when there is no player to report
	// on (unmounted, hidden page, scrolled away). Followers report stalls to everyone; the
	// host feeds its own stall into the hold.
	observePlayer(sample: BufferSample | null): Array<Outgoing> {
		const current = this.current;
		const local = this.local;
		if (!current || !local) return [];
		if (this.role === 'host') {
			if (!sample) return this.applyTransition(current, local, this.reporter.stop());
			const playing = current.timeline.playing && !this.hold.holding;
			return this.applyTransition(current, local, this.reporter.update(sample, playing));
		}
		const eligible =
			this.role === 'follower' && this.followerStatus === 'synced' && sample !== null && this.hostCaps?.has('hold');
		if (!eligible || !sample) return this.applyTransition(current, local, this.reporter.stop());
		const playing = current.timeline.playing && this.followerHold === null;
		return this.applyTransition(current, local, this.reporter.update(sample, playing));
	}

	// Messages

	receive(sender: string, message: WatchPartyMessage): Array<Outgoing> {
		if (!this.local || sender === this.local || !isValidIdentity(sender)) return [];
		if ('sid' in message && message.sid !== undefined && this.isEnded(message.sid)) return [];
		const current = this.current;
		switch (message.type) {
			case 'hello':
				this.noteCaps(sender, message.caps);
				return this.receiveHello(sender);
			case 'ack':
				this.noteCaps(sender, message.caps);
				return this.receiveAck(sender, message.sid);
			case 'state':
				return this.receiveState(sender, message);
			case 'host':
				return this.receiveHandoff(sender, message);
			case 'orphan':
				if (!current || message.sid !== current.sid || message.gen !== current.gen) return [];
				if (sender !== current.host) return [];
				this.departed.add(sender);
				return this.elect();
			case 'end':
				if (!current || message.sid !== current.sid || message.gen !== current.gen) return [];
				if (sender !== current.host) return [];
				this.markEnded(current.sid);
				this.goIdle();
				return [];
			case 'queue':
				return this.receiveQueue(sender, message);
			case 'queue-add':
				return this.receiveQueueAdd(sender, message);
			case 'queue-nack':
				return this.receiveQueueNack(sender, message);
			case 'control-request':
				return this.receiveControlRequest(sender, message.sid, message.gen);
			case 'control-reply':
				return this.receiveControlReply(sender, message);
			case 'buffering':
				return this.receiveBuffering(sender, message);
		}
	}

	private receiveHello(sender: string): Array<Outgoing> {
		const current = this.current;
		if (this.role !== 'host' || !current) return [];
		const now = this.now();
		const last = this.helloRepliedAt.get(sender);
		if (last !== undefined && now - last < HELLO_REPLY_MIN_MS) return [];
		this.helloRepliedAt.set(sender, now);
		const out: Array<Outgoing> = [{message: this.stateMessage(), to: sender}];
		if (this.queue.qrev > 0) out.push({message: this.queue.message(current.sid, current.gen), to: sender});
		return out;
	}

	private receiveAck(sender: string, sid: string): Array<Outgoing> {
		const current = this.current;
		if (!current || sid !== current.sid || !this.present.has(sender)) return [];
		if (current.members.has(sender) || current.members.size >= MAX_MEMBERS) return [];
		current.members.add(sender);
		this.addKnown(current, [sender]);
		return this.role === 'host' ? [this.broadcastState()] : [];
	}

	private receiveState(sender: string, message: StateMessage): Array<Outgoing> {
		if (message.host !== sender) return [];
		const current = this.current;
		if (!current) return this.adopt(message);
		const sameClaim = message.sid === current.sid && message.gen === current.gen && message.host === current.host;
		if (sameClaim) {
			if (this.role === 'host') return [];
			return this.followState(current, message);
		}
		const member = current.members.has(sender) || current.known.has(sender);
		// A new session from the host we follow, or the rollover after MAX_GEN.
		const restart =
			message.sid !== current.sid &&
			message.gen === 1 &&
			((sender === current.host && this.role !== 'host') || (current.gen >= MAX_GEN && member));
		if (restart) return this.adopt(message);
		if (!isGenWithinStep(message.gen, current.gen)) return [];
		// Only two real conflicts reach here: a split election between members of this session,
		// and two people starting a session at the same moment. Anyone else claiming a higher
		// gen is not taking over.
		const eligible = message.sid === current.sid ? member : message.gen === 1 && current.gen === 1;
		if (eligible && compareClaims(message, current) > 0) return this.adopt(message);
		if (this.role !== 'host') return [];
		const now = this.now();
		if (now - this.lastConflictResendAt < CONFLICT_RESEND_MIN_MS) return [];
		this.lastConflictResendAt = now;
		// Winning a conflict: the other side's followers need our queue as well.
		this.queueSentFor = null;
		return this.hostBroadcast();
	}

	private receiveHandoff(sender: string, message: StateFields): Array<Outgoing> {
		const current = this.current;
		const local = this.local;
		if (!current || !local || message.sid !== current.sid || sender !== current.host) return [];
		if (message.gen !== current.gen + 1 || !current.members.has(message.host)) return [];
		if (!this.isPresent(message.host)) return [];
		const now = this.now();
		current.gen = message.gen;
		current.host = message.host;
		current.members = this.membersFrom(message.members);
		this.addKnown(current, current.members);
		current.timeline = this.timelineFrom(message, now);
		this.lastStateAt = now;
		this.departed.clear();
		this.hostChanged(message.host);
		if (message.host !== local) {
			// `host` carries no caps; the new host's first `state` brings its own.
			this.hostCaps = null;
			return [];
		}
		this.becomeHost();
		return this.hostBroadcast();
	}

	private receiveQueue(sender: string, message: QueueMessage): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'follower' || sender !== current.host) return [];
		if (message.sid !== current.sid || message.gen !== current.gen) return [];
		this.queue.accept(message, sender);
		const added = this.addResult;
		const waiting = added?.status === 'sent' || added?.status === 'host-changed';
		if (added && waiting && (this.queue.includes(added.videoId) || current.timeline.videoId === added.videoId)) {
			this.addResult = {...added, status: 'added'};
		}
		return [];
	}

	private receiveQueueAdd(sender: string, message: QueueAddMessage): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host' || message.sid !== current.sid) return [];
		if (!current.members.has(sender) || !this.present.has(sender)) return [];
		const by = userIdOf(sender);
		if (by === null) return [];
		const item: QueueItem = {videoId: message.videoId, by};
		if (message.start !== undefined && message.start > 0) item.start = message.start;
		const result = this.queue.add(item, current.timeline.videoId, this.now(), false);
		if (!result.ok) {
			const nack: QueueNackMessage = {
				type: 'queue-nack',
				sid: current.sid,
				videoId: message.videoId,
				reason: result.reason,
			};
			return [{message: nack, to: sender}];
		}
		return this.flushQueue(current);
	}

	private receiveQueueNack(sender: string, message: QueueNackMessage): Array<Outgoing> {
		const current = this.current;
		const added = this.addResult;
		if (!current || this.role !== 'follower' || sender !== current.host || message.sid !== current.sid) return [];
		if (added?.status !== 'sent' || added.videoId !== message.videoId) return [];
		this.addResult = {...added, status: message.reason};
		return [];
	}

	private receiveControlRequest(sender: string, sid: string, gen: number): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host' || sid !== current.sid || gen !== current.gen) return [];
		if (!current.members.has(sender) || !this.present.has(sender)) return [];
		if (this.desk.receive(sender, this.now()) !== 'busy') return [];
		return [{message: this.controlReply(current, 'busy'), to: sender}];
	}

	private receiveControlReply(sender: string, message: ControlReplyMessage): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'follower' || sender !== current.host || message.sid !== current.sid) return [];
		this.requester.reply(sender, message.reason, this.now());
		return [];
	}

	private receiveBuffering(sender: string, message: BufferingMessage): Array<Outgoing> {
		const current = this.current;
		if (!current || message.sid !== current.sid || message.gen !== current.gen) return [];
		if (!current.members.has(sender) || !this.present.has(sender)) return [];
		if (message.waiting) this.waitingSeen.add(sender);
		else this.waitingSeen.delete(sender);
		if (this.role === 'host') this.hold.report(sender, message.waiting, this.now());
		return [];
	}

	private adopt(message: StateMessage): Array<Outgoing> {
		const previous = this.current;
		const sameSid = previous?.sid === message.sid;
		const now = this.now();
		const members = this.membersFrom(message.members);
		if (this.role === 'host') this.stopHosting();
		if (!sameSid) this.resetFull();
		this.current = {
			sid: message.sid,
			gen: message.gen,
			host: message.host,
			members,
			known: new Set(sameSid && previous ? previous.known : []),
			timeline: this.timelineFrom(message, now),
		};
		this.addKnown(this.current, members);
		this.departed.clear();
		this.lastStateAt = now;
		if (this.role !== 'follower' || !sameSid) {
			this.role = 'follower';
			this.followerStatus = this.joinedSids.has(message.sid) ? 'synced' : 'pending';
		}
		if (previous && previous.host !== message.host) this.hostChanged(message.host);
		this.noteHostState(this.current, message, previous?.gen !== message.gen);
		return this.reAckIfMissing(this.current);
	}

	private followState(current: Current, message: StateMessage): Array<Outgoing> {
		const now = this.now();
		current.timeline = this.timelineFrom(message, now);
		current.members = this.membersFrom(message.members);
		this.addKnown(current, current.members);
		this.lastStateAt = now;
		this.noteHostState(current, message, false);
		return this.reAckIfMissing(current);
	}

	// What a follower learns from the host's `state` beyond the timeline.
	private noteHostState(current: Current, message: StateMessage, genChanged: boolean): void {
		const caps = new Set(message.caps ?? []);
		this.hostCaps = caps;
		this.memberIsFull.set(message.host, message.caps !== undefined);
		if (genChanged) this.newVideoForFollower();
		const wasHolding = this.followerHold !== null;
		this.followerHold = message.hold ? message.position : null;
		if (wasHolding && this.followerHold === null) {
			this.waitingSeen.clear();
			// A hold that ends paused was cancelled and the host forgot every report, so a
			// stall that goes on is reported again. After a resume or timeout the report stands.
			if (!message.playing) this.reporter.rearm();
		}
		// A host without these never answers a pending add or request.
		if (!caps.has('control')) this.requester.abandon(this.now());
		if (!caps.has('queue')) {
			if (this.addResult?.status === 'sent') this.addResult = {...this.addResult, status: 'host-changed'};
			this.queue.clear();
			return;
		}
		// qrev 0: the host's queue never changed, so it is empty and there is nothing to ask for.
		if (message.qrev === 0) {
			this.queue.accept(
				{type: 'queue', sid: current.sid, gen: current.gen, qrev: 0, autoplay: false, items: []},
				current.host,
			);
		}
		this.queue.noteState(current.gen, current.host, message.qrev, this.now());
	}

	// The host may have missed our ack; send it again until its member list has us.
	private reAckIfMissing(current: Current): Array<Outgoing> {
		const local = this.local;
		if (!local || !this.joinedSids.has(current.sid) || current.members.has(local)) return [];
		return [{message: this.ack(current)}];
	}

	private elect(): Array<Outgoing> {
		const current = this.current;
		const local = this.local;
		if (!current || !local) return [];
		const present = new Set(this.present);
		present.add(local);
		const departed = new Set(this.departed);
		departed.add(current.host);
		const winner = electHost(current.members, present, departed);
		if (winner === null) {
			this.goIdle();
			return [];
		}
		this.departed.add(current.host);
		this.followerHold = null;
		this.hostCaps = null;
		if (winner !== local) return [];
		const now = this.now();
		this.bumpGen(current);
		current.host = local;
		current.timeline = {...rebaseTimeline(current.timeline, now), playing: false};
		this.becomeHost();
		this.departed.clear();
		return this.hostBroadcast();
	}

	private holdStep(current: Current, now: number, hostPlayerTime: number | null): Array<Outgoing> {
		const end = this.hold.check(now);
		if (end) return this.endHold(current, end, now);
		if (!this.hold.canStart(now, current.timeline.playing)) return [];
		const position = clampPosition(hostPlayerTime ?? expectedPosition(current.timeline, now));
		this.hold.start(now, position);
		this.autoplayTimer.cancel();
		current.timeline = {...current.timeline, playing: false, position, anchor: now};
		return this.hostBroadcast();
	}

	// Resumes from the hold position, except for a cancel, where the host's own action is
	// already the timeline.
	private endHold(current: Current, reason: HoldEnd, now: number): Array<Outgoing> {
		const position = this.hold.position;
		this.finishHold(reason, now);
		if (reason !== 'cancel' && position !== null) {
			current.timeline = {...current.timeline, playing: true, position, anchor: now};
		}
		return this.hostBroadcast();
	}

	private endHoldQuietly(reason: HoldEnd): void {
		if (this.hold.holding) this.finishHold(reason, this.now());
	}

	// The host's list is empty afterwards. After a cancel nobody is left out, so the host's own
	// stall that goes on is reported again; after a timeout or resume the report stands.
	private finishHold(reason: HoldEnd, now: number): void {
		this.hold.end(reason, now);
		this.waitingSeen.clear();
		if (reason === 'cancel') this.reporter.rearm();
	}

	private applyTransition(current: Current, local: string, transition: BufferTransition): Array<Outgoing> {
		if (transition === null) return [];
		const waiting = transition === 'waiting';
		if (waiting) this.waitingSeen.add(local);
		else this.waitingSeen.delete(local);
		if (this.role === 'host') this.hold.report(local, waiting, this.now());
		if (this.role === 'follower' && !this.hostCaps?.has('hold') && waiting) return [];
		return [{message: {type: 'buffering', sid: current.sid, gen: current.gen, waiting}}];
	}

	private checkTimelineEnd(current: Current, now: number): void {
		const timeline = current.timeline;
		if (!timeline.playing || this.hold.holding) return;
		const duration = this.durations.fixedFor(timeline.videoId);
		if (duration === null || expectedPosition(timeline, now) < duration) return;
		current.timeline = {...timeline, playing: false, position: duration, anchor: now};
		this.noteEnded();
		this.lastSentAt = Number.NEGATIVE_INFINITY;
	}

	private noteEnded(): void {
		if (this.videoEnded) return;
		this.videoEnded = true;
		if (this.queue.autoplay && this.queue.items.length > 0) this.autoplayTimer.schedule(this.now());
	}

	private clearEnd(): void {
		this.videoEnded = false;
		this.autoplayTimer.cancel();
		this.needsPlayTap = false;
	}

	private heartbeatIfDue(): Array<Outgoing> {
		return this.now() - this.lastSentAt >= HEARTBEAT_MS ? this.hostBroadcast() : [];
	}

	// The host's `state`, and the queue when its (gen, host) changed since the last one went
	// out or an edit is waiting. A queue that never changed isn't sent.
	private hostBroadcast(): Array<Outgoing> {
		const current = this.current;
		if (!current) return [];
		const out: Array<Outgoing> = [this.broadcastState()];
		const sentFor = this.queueSentFor;
		const ownerChanged = sentFor === null || sentFor.gen !== current.gen || sentFor.host !== current.host;
		if (ownerChanged && this.queue.qrev > 0) {
			this.queue.takeSend(this.now(), true);
			this.queueSentFor = {gen: current.gen, host: current.host};
			out.push({message: this.queue.message(current.sid, current.gen)});
			return out;
		}
		if (ownerChanged) this.queueSentFor = {gen: current.gen, host: current.host};
		out.push(...this.flushQueue(current));
		return out;
	}

	private flushQueue(current: Current): Array<Outgoing> {
		if (this.role !== 'host' || !this.queue.takeSend(this.now())) return [];
		this.queueSentFor = {gen: current.gen, host: current.host};
		return [{message: this.queue.message(current.sid, current.gen)}];
	}

	private becomeHost(): void {
		const current = this.current;
		const local = this.local;
		this.role = 'host';
		this.followerStatus = 'synced';
		this.followerHold = null;
		this.hostCaps = null;
		this.queueSentFor = null;
		this.desk.clear();
		this.hold.reset();
		this.reporter.reset();
		this.requester.reset();
		this.queue.resetLimits();
		this.clearEnd();
		if (current && local) this.queue.adoptAsHost({gen: current.gen, host: local});
	}

	private stopHosting(): void {
		this.desk.clear();
		this.hold.reset();
		this.reporter.reset();
		this.queue.resetLimits();
		this.queueSentFor = null;
		this.hostCaps = null;
		this.waitingSeen.clear();
		this.clearEnd();
		this.advance = null;
	}

	private hostChanged(host: string): void {
		this.requester.hostChanged(host, this.now());
		this.followerHold = null;
		this.waitingSeen.clear();
		if (this.addResult?.status === 'sent') this.addResult = {...this.addResult, status: 'host-changed'};
	}

	private newVideoForFollower(): void {
		this.reporter.reset();
		this.waitingSeen.clear();
	}

	private noteCaps(sender: string, caps: ReadonlyArray<Capability> | undefined): void {
		if (this.memberIsFull.size >= MAX_KNOWN && !this.memberIsFull.has(sender)) return;
		this.memberIsFull.set(sender, caps !== undefined);
	}

	private isMember(): boolean {
		const local = this.local;
		return (
			this.role === 'follower' &&
			this.followerStatus !== 'pending' &&
			local !== null &&
			(this.current?.members.has(local) ?? false)
		);
	}

	private hello(): Outgoing {
		const sid = this.current?.sid;
		return {message: sid ? {type: 'hello', sid, caps: [...FULL_CAPS]} : {type: 'hello', caps: [...FULL_CAPS]}};
	}

	private ack(current: Current): WatchPartyMessage {
		return {type: 'ack', sid: current.sid, gen: current.gen, caps: [...FULL_CAPS]};
	}

	private controlReply(current: Current, reason: ControlReplyMessage['reason']): ControlReplyMessage {
		return {type: 'control-reply', sid: current.sid, gen: current.gen, reason};
	}

	private bumpGen(current: Current): void {
		if (this.role === 'host') {
			this.hold.clearWaiting();
			this.waitingSeen.clear();
			this.reporter.reset();
		}
		if (current.gen + 1 > MAX_GEN) {
			this.ended.delete(current.sid);
			current.sid = this.createSid();
			current.gen = 1;
			this.rememberJoined(current.sid);
			return;
		}
		current.gen += 1;
	}

	private addKnown(current: Current, identities: Iterable<string>): void {
		for (const identity of identities) {
			if (current.known.size >= MAX_KNOWN) return;
			current.known.add(identity);
		}
	}

	private membersFrom(members: ReadonlyArray<string>): Set<string> {
		return new Set(members.slice(0, MAX_MEMBERS));
	}

	private timelineFrom(message: StateFields, now: number): Timeline {
		return {
			videoId: message.videoId,
			playing: message.playing,
			position: message.position,
			rate: message.rate,
			anchor: now,
		};
	}

	private stateFields(current: Current): StateFields {
		const now = this.now();
		return {
			sid: current.sid,
			gen: current.gen,
			host: current.host,
			videoId: current.timeline.videoId,
			playing: current.timeline.playing,
			position: Math.round(expectedPosition(current.timeline, now) * 1000) / 1000,
			rate: current.timeline.rate,
			sentAt: Math.max(1, Math.floor(now)),
			members: [...current.members].slice(0, MAX_MEMBERS),
		};
	}

	private stateMessage(): StateMessage {
		const current = this.current;
		if (!current) throw new Error('No watch party session');
		this.lastSentAt = this.now();
		const message: StateMessage = {
			type: 'state',
			...this.stateFields(current),
			caps: [...FULL_CAPS],
			qrev: this.queue.qrev,
		};
		// Every state during a hold says so: a follower treats a state without it as the end.
		if (this.hold.holding) message.hold = true;
		return message;
	}

	private broadcastState(): Outgoing {
		return {message: this.stateMessage()};
	}

	private rememberJoined(sid: string): void {
		this.joinedSids.delete(sid);
		this.joinedSids.add(sid);
		while (this.joinedSids.size > MAX_JOINED_SIDS) {
			const oldest = this.joinedSids.values().next().value;
			if (oldest === undefined) break;
			this.joinedSids.delete(oldest);
		}
	}

	// Once a sid is ended it never counts as joined again, even if its tombstone is evicted.
	private markEnded(sid: string): void {
		this.joinedSids.delete(sid);
		this.ended.delete(sid);
		this.ended.set(sid, this.now());
		while (this.ended.size > MAX_ENDED_SIDS) {
			const oldest = this.ended.keys().next().value;
			if (oldest === undefined) break;
			this.ended.delete(oldest);
		}
	}

	private resetFull(): void {
		this.queue.clear();
		this.queue.resetLimits();
		this.queueSentFor = null;
		this.desk.clear();
		this.requester.reset();
		this.hold.reset();
		this.reporter.reset();
		this.hostCaps = null;
		this.followerHold = null;
		this.waitingSeen.clear();
		this.addResult = null;
		this.advance = null;
		this.clearEnd();
	}

	private goIdle(): void {
		this.current = null;
		this.role = 'idle';
		this.followerStatus = 'pending';
		this.departed.clear();
		this.resetFull();
		this.memberIsFull.clear();
	}
}
