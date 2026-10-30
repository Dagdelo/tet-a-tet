// SPDX-License-Identifier: AGPL-3.0-or-later

import {type ControlReplyReason, userIdOf} from '@app/features/tetatet/watch_party/WatchPartyProtocol';

export const CONTROL_REQUEST_TTL_MS = 30_000;
export const CONTROL_REQUEST_COOLDOWN_MS = 30_000;
export const MAX_OPEN_CONTROL_REQUESTS = 4;
// The requester gives up a little after the host would have expired the request.
export const CONTROL_REQUEST_GIVE_UP_MS = CONTROL_REQUEST_TTL_MS + 5000;

export interface OpenRequest {
	identity: string;
	userId: string;
	at: number;
}

export type RequestOutcome = 'opened' | 'busy' | 'ignored';

// The host's open requests. Limits are keyed on the user id, so a second device or a
// reconnect shares them. They live only in this host's memory.
export class ControlRequestDesk {
	private open: Array<OpenRequest> = [];
	private readonly cooldownUntil = new Map<string, number>();

	get requests(): ReadonlyArray<OpenRequest> {
		return this.open;
	}

	// Eligibility (member, present, not the host, matching sid and gen) is the caller's job.
	receive(identity: string, now: number): RequestOutcome {
		const userId = userIdOf(identity);
		if (userId === null) return 'ignored';
		if (this.open.some((request) => request.userId === userId)) return 'ignored';
		if ((this.cooldownUntil.get(userId) ?? 0) > now) return 'ignored';
		if (this.open.length >= MAX_OPEN_CONTROL_REQUESTS) {
			this.cooldownUntil.set(userId, now + CONTROL_REQUEST_COOLDOWN_MS);
			return 'busy';
		}
		this.open = [...this.open, {identity, userId, at: now}];
		return 'opened';
	}

	// Requests older than the TTL. They are closed and their senders cool down.
	expire(now: number): Array<OpenRequest> {
		const expired = this.open.filter((request) => now - request.at >= CONTROL_REQUEST_TTL_MS);
		if (expired.length === 0) return [];
		for (const request of expired) this.cooldownUntil.set(request.userId, now + CONTROL_REQUEST_COOLDOWN_MS);
		this.open = this.open.filter((request) => !expired.includes(request));
		return expired;
	}

	decline(identity: string, now: number): boolean {
		const request = this.open.find((entry) => entry.identity === identity);
		if (!request) return false;
		this.cooldownUntil.set(request.userId, now + CONTROL_REQUEST_COOLDOWN_MS);
		this.open = this.open.filter((entry) => entry !== request);
		return true;
	}

	has(identity: string): boolean {
		return this.open.some((request) => request.identity === identity);
	}

	// The requester left: the row goes away and nothing is sent. The cooldown still starts, so
	// a reconnect doesn't bring a new prompt straight back.
	remove(identity: string, now: number): void {
		const request = this.open.find((entry) => entry.identity === identity);
		if (!request) return;
		this.cooldownUntil.set(request.userId, now + CONTROL_REQUEST_COOLDOWN_MS);
		this.open = this.open.filter((entry) => entry !== request);
	}

	// Accepting passes control, which closes every request without a reply.
	clear(): void {
		this.open = [];
		this.cooldownUntil.clear();
	}
}

export type RequesterStatus = 'idle' | 'asked' | 'cooldown';
export type RequesterResult = ControlReplyReason | null;

// The asking side: one request at a time, then a cooldown that matches the host's.
export class ControlRequester {
	private askedAt: number | null = null;
	private askedHost: string | null = null;
	private cooldownUntil = 0;
	// Why the last request ended, for the panel. null when it ended without an answer
	// from the host we asked (the host changed).
	result: RequesterResult = null;

	status(now: number): RequesterStatus {
		if (this.askedAt !== null) return 'asked';
		return now < this.cooldownUntil ? 'cooldown' : 'idle';
	}

	get cooldownEndsAt(): number {
		return this.cooldownUntil;
	}

	ask(host: string, now: number): boolean {
		if (this.status(now) !== 'idle') return false;
		this.askedAt = now;
		this.askedHost = host;
		this.result = null;
		return true;
	}

	isOpenWith(host: string): boolean {
		return this.askedAt !== null && this.askedHost === host;
	}

	// A `control-reply`. The caller has checked that it comes from the current host.
	reply(sender: string, reason: ControlReplyReason, now: number): boolean {
		if (!this.isOpenWith(sender)) return false;
		this.finish(reason, now);
		return true;
	}

	hostChanged(host: string, now: number): void {
		if (this.askedAt === null || this.askedHost === host) return;
		this.finish(null, now);
	}

	// The host can't answer (it has no `control` cap): the request ends without a result.
	abandon(now: number): void {
		if (this.askedAt !== null) this.finish(null, now);
	}

	// True when the request just ran out with no answer.
	tick(now: number): boolean {
		if (this.askedAt === null || now - this.askedAt < CONTROL_REQUEST_GIVE_UP_MS) return false;
		this.finish('expired', now);
		return true;
	}

	reset(): void {
		this.askedAt = null;
		this.askedHost = null;
		this.cooldownUntil = 0;
		this.result = null;
	}

	private finish(result: RequesterResult, now: number): void {
		this.askedAt = null;
		this.askedHost = null;
		this.result = result;
		this.cooldownUntil = now + CONTROL_REQUEST_COOLDOWN_MS;
	}
}
