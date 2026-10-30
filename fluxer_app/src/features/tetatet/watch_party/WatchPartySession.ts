// SPDX-License-Identifier: AGPL-3.0-or-later

import {compareClaims, electHost, isGenWithinStep} from '@app/features/tetatet/watch_party/WatchPartyElection';
import {
	isValidIdentity,
	MAX_GEN,
	MAX_MEMBERS,
	type StateFields,
	type StateMessage,
	type WatchPartyMessage,
} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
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
const CONFLICT_RESEND_MIN_MS = 1000;
const MAX_KNOWN = MAX_MEMBERS * 4;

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
		this.role = 'host';
		this.followerStatus = 'synced';
		this.departed.clear();
		return [this.broadcastState()];
	}

	changeVideo(videoId: string, startSeconds: number): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host') return [];
		this.bumpGen(current);
		current.timeline = {
			videoId,
			playing: false,
			position: clampPosition(startSeconds),
			rate: current.timeline.rate,
			anchor: this.now(),
		};
		return [this.broadcastState()];
	}

	applyHostSample(sample: HostSample): Array<Outgoing> {
		const current = this.current;
		if (!current || this.role !== 'host') return [];
		if (sample.videoChanged) this.bumpGen(current);
		current.timeline = sample.timeline;
		if (sample.broadcast || this.now() - this.lastSentAt >= HEARTBEAT_MS) return [this.broadcastState()];
		return [];
	}

	// Called about once a second: heartbeats for the host, the silence check for followers.
	tick(): Array<Outgoing> {
		const current = this.current;
		if (!current) return [];
		const now = this.now();
		if (this.role === 'host') {
			return now - this.lastSentAt >= HEARTBEAT_MS ? [this.broadcastState()] : [];
		}
		if (now - this.lastStateAt > HOST_SILENCE_MS && !this.isPresent(current.host)) {
			this.lastStateAt = now;
			return this.elect();
		}
		return [];
	}

	passControl(to: string): Array<Outgoing> {
		const current = this.current;
		const local = this.local;
		if (!current || !local || this.role !== 'host' || to === local) return [];
		if (!current.members.has(to) || !this.present.has(to) || current.gen >= MAX_GEN) return [];
		const now = this.now();
		current.gen += 1;
		current.host = to;
		current.timeline = rebaseTimeline(current.timeline, now);
		this.lastStateAt = now;
		this.role = 'follower';
		this.followerStatus = 'synced';
		return [{message: {type: 'host', ...this.stateFields(current)}}];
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
		return [{message: {type: 'ack', sid: current.sid, gen: current.gen}}];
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
		if (this.role === 'host') return [this.broadcastState()];
		return [{message: this.current ? {type: 'hello', sid: this.current.sid} : {type: 'hello'}}];
	}

	receive(sender: string, message: WatchPartyMessage): Array<Outgoing> {
		if (!this.local || sender === this.local || !isValidIdentity(sender)) return [];
		if ('sid' in message && message.sid !== undefined && this.isEnded(message.sid)) return [];
		const current = this.current;
		switch (message.type) {
			case 'hello':
				return this.receiveHello(sender);
			case 'ack':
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
		}
	}

	private receiveHello(sender: string): Array<Outgoing> {
		if (this.role !== 'host') return [];
		const now = this.now();
		const last = this.helloRepliedAt.get(sender);
		if (last !== undefined && now - last < HELLO_REPLY_MIN_MS) return [];
		this.helloRepliedAt.set(sender, now);
		return [{message: this.stateMessage(), to: sender}];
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
		return [this.broadcastState()];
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
		if (message.host !== local) return [];
		this.role = 'host';
		this.followerStatus = 'synced';
		return [this.broadcastState()];
	}

	private adopt(message: StateFields): Array<Outgoing> {
		const previous = this.current;
		const sameSid = previous?.sid === message.sid;
		const now = this.now();
		const members = this.membersFrom(message.members);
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
		return this.reAckIfMissing(this.current);
	}

	private followState(current: Current, message: StateFields): Array<Outgoing> {
		const now = this.now();
		current.timeline = this.timelineFrom(message, now);
		current.members = this.membersFrom(message.members);
		this.addKnown(current, current.members);
		this.lastStateAt = now;
		return this.reAckIfMissing(current);
	}

	// The host may have missed our ack; send it again until its member list has us.
	private reAckIfMissing(current: Current): Array<Outgoing> {
		const local = this.local;
		if (!local || !this.joinedSids.has(current.sid) || current.members.has(local)) return [];
		return [{message: {type: 'ack', sid: current.sid, gen: current.gen}}];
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
		if (winner !== local) return [];
		const now = this.now();
		this.bumpGen(current);
		current.host = local;
		current.timeline = {...rebaseTimeline(current.timeline, now), playing: false};
		this.role = 'host';
		this.followerStatus = 'synced';
		this.departed.clear();
		return [this.broadcastState()];
	}

	private bumpGen(current: Current): void {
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
		return {type: 'state', ...this.stateFields(current)};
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

	private goIdle(): void {
		this.current = null;
		this.role = 'idle';
		this.followerStatus = 'pending';
		this.departed.clear();
	}
}
