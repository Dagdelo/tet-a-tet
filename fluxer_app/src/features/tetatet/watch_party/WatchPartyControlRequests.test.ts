// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	CONTROL_REQUEST_COOLDOWN_MS,
	CONTROL_REQUEST_GIVE_UP_MS,
	CONTROL_REQUEST_TTL_MS,
	ControlRequestDesk,
	ControlRequester,
	MAX_OPEN_CONTROL_REQUESTS,
} from '@app/features/tetatet/watch_party/WatchPartyControlRequests';
import {describe, expect, it} from 'vitest';

const HOST = 'user_1_a';
const B = 'user_2_b';
const B2 = 'user_2_phone';

describe('ControlRequestDesk', () => {
	it('keeps one open request per user, across their connections', () => {
		const desk = new ControlRequestDesk();
		expect(desk.receive(B, 0)).toBe('opened');
		expect(desk.receive(B, 1)).toBe('ignored');
		expect(desk.receive(B2, 2)).toBe('ignored');
		expect(desk.requests.map((r) => r.identity)).toEqual([B]);
	});

	it(`answers busy past ${MAX_OPEN_CONTROL_REQUESTS} open requests`, () => {
		const desk = new ControlRequestDesk();
		for (let i = 0; i < MAX_OPEN_CONTROL_REQUESTS; i++) expect(desk.receive(`user_${10 + i}_x`, 0)).toBe('opened');
		expect(desk.receive('user_99_x', 0)).toBe('busy');
		expect(desk.receive('user_99_x', 1)).toBe('ignored');
	});

	it('expires requests at the TTL and starts their cooldown', () => {
		const desk = new ControlRequestDesk();
		desk.receive(B, 0);
		expect(desk.expire(CONTROL_REQUEST_TTL_MS - 1)).toEqual([]);
		expect(desk.expire(CONTROL_REQUEST_TTL_MS).map((r) => r.identity)).toEqual([B]);
		expect(desk.receive(B, CONTROL_REQUEST_TTL_MS + 1)).toBe('ignored');
		expect(desk.receive(B2, CONTROL_REQUEST_TTL_MS + CONTROL_REQUEST_COOLDOWN_MS)).toBe('opened');
	});

	it('declines with a cooldown, and a leaving requester cools down too', () => {
		const desk = new ControlRequestDesk();
		desk.receive(B, 0);
		expect(desk.decline(B, 10)).toBe(true);
		expect(desk.decline(B, 11)).toBe(false);
		expect(desk.receive(B, 10 + CONTROL_REQUEST_COOLDOWN_MS - 1)).toBe('ignored');
		const reopened = 10 + CONTROL_REQUEST_COOLDOWN_MS;
		expect(desk.receive(B, reopened)).toBe('opened');
		desk.remove(B, reopened + 1);
		expect(desk.has(B)).toBe(false);
		expect(desk.receive(B2, reopened + 2)).toBe('ignored');
		expect(desk.receive(B2, reopened + 1 + CONTROL_REQUEST_COOLDOWN_MS - 1)).toBe('ignored');
		expect(desk.receive(B2, reopened + 1 + CONTROL_REQUEST_COOLDOWN_MS)).toBe('opened');
	});

	it('starts no cooldown when someone without a request leaves', () => {
		const desk = new ControlRequestDesk();
		desk.remove(B, 0);
		expect(desk.receive(B, 1)).toBe('opened');
	});

	it('drops everything on clear', () => {
		const desk = new ControlRequestDesk();
		desk.receive(B, 0);
		desk.receive('user_3_c', 0);
		desk.decline('user_3_c', 0);
		desk.clear();
		expect(desk.requests).toEqual([]);
		expect(desk.receive('user_3_c', 1)).toBe('opened');
	});
});

describe('ControlRequester', () => {
	it('asks once, then waits for a reply from the host it asked', () => {
		const requester = new ControlRequester();
		expect(requester.ask(HOST, 0)).toBe(true);
		expect(requester.ask(HOST, 1)).toBe(false);
		expect(requester.status(1)).toBe('asked');
		expect(requester.reply('user_9_z', 'declined', 2)).toBe(false);
		expect(requester.reply(HOST, 'declined', 3)).toBe(true);
		expect(requester.result).toBe('declined');
		expect(requester.status(4)).toBe('cooldown');
		expect(requester.status(3 + CONTROL_REQUEST_COOLDOWN_MS)).toBe('idle');
	});

	it('gives up when nothing comes back', () => {
		const requester = new ControlRequester();
		requester.ask(HOST, 0);
		expect(requester.tick(CONTROL_REQUEST_GIVE_UP_MS - 1)).toBe(false);
		expect(requester.tick(CONTROL_REQUEST_GIVE_UP_MS)).toBe(true);
		expect(requester.result).toBe('expired');
		expect(requester.status(CONTROL_REQUEST_GIVE_UP_MS + 1)).toBe('cooldown');
	});

	it('ends the request when the host changes', () => {
		const requester = new ControlRequester();
		requester.ask(HOST, 0);
		requester.hostChanged(HOST, 1);
		expect(requester.status(1)).toBe('asked');
		requester.hostChanged(B, 2);
		expect(requester.status(2)).toBe('cooldown');
		expect(requester.result).toBeNull();
		expect(requester.isOpenWith(HOST)).toBe(false);
		requester.reset();
		expect(requester.status(3)).toBe('idle');
	});

	it('ends the request without a result when the host loses the control cap', () => {
		const requester = new ControlRequester();
		requester.abandon(0);
		expect(requester.status(0)).toBe('idle');
		requester.ask(HOST, 1);
		requester.abandon(2);
		expect(requester.status(2)).toBe('cooldown');
		expect(requester.result).toBeNull();
		expect(requester.status(2 + CONTROL_REQUEST_COOLDOWN_MS)).toBe('idle');
	});
});
