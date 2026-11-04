// SPDX-License-Identifier: AGPL-3.0-or-later
import type {GatewayVoiceStateEntry} from '@app/api/infrastructure/IGatewayService';
import {NoopGatewayService} from '@app/api/test/NoopGatewayService';

export class CallGateway extends NoopGatewayService {
	roster: Array<GatewayVoiceStateEntry> = [];
	events: Array<{userId: string; data: unknown}> = [];
	hanging = new Set<string>();
	rosters = new Map<string, Array<GatewayVoiceStateEntry>>();
	override async getVoiceStatesForChannel(params: Parameters<NoopGatewayService['getVoiceStatesForChannel']>[0]) {
		return {voiceStates: this.rosters.get(String(params.channelId)) ?? this.roster};
	}
	override async dispatchPresence(params: Parameters<NoopGatewayService['dispatchPresence']>[0]) {
		if (params.event !== 'SOUNDBOARD_SOUND_PLAY') return;
		this.events.push({userId: String(params.userId), data: params.data});
		if (this.hanging.has(String(params.userId))) await new Promise(() => {});
	}
}

export async function setupGuildCall(harness: import('@app/api/test/ApiTestHarness').ApiTestHarness) {
	const {setupTestGuildWithMembers, createChannel} = await import('@app/api/guild/tests/GuildTestUtils');
	const {createTestAccount} = await import('@app/api/auth/tests/AuthTestUtils');
	const {makeTestWav} = await import('./SoundboardWavFixtures');
	const {setInjectedGatewayService} = await import('@app/api/middleware/ServiceRegistry');
	const gateway = new CallGateway();
	setInjectedGatewayService(gateway);
	const group = await setupTestGuildWithMembers(harness, 7);
	const outsider = await createTestAccount(harness);
	const channel = await createChannel(harness, group.owner.token, group.guild.id, 'voice', 2);
	gateway.rosters.set(
		channel.id,
		[...group.members, outsider].map((account, i) => ({
			userId: account.userId,
			connectionId: `c${i}`,
			channelId: channel.id,
		})),
	);
	const sender = group.members[0];
	const upload = await harness.requestJson({
		method: 'POST',
		path: '/tetatet/soundboard/@me/sounds',
		headers: {authorization: sender.token},
		body: {name: 'sound', audio: Buffer.from(makeTestWav({sampleRate: 48000, durationMs: 200})).toString('base64')},
	});
	if (upload.status !== 201) throw new Error(`upload failed: ${upload.status}`);
	const sound = (await upload.json()) as {id: string};
	const play = (account = sender, connection = 'c0', playId = 'guild-play-000000001', soundId = sound.id) =>
		harness.requestJson({
			method: 'POST',
			path: `/tetatet/soundboard/channels/${channel.id}/plays`,
			headers: {authorization: account.token},
			body: {sound_id: soundId, connection_id: connection, play_id: playId},
		});
	const picker = (account = sender) =>
		harness.requestJson({
			path: `/tetatet/soundboard/channels/${channel.id}/picker`,
			headers: {authorization: account.token},
		});
	const deny = async (id: string, permission: bigint, channelId = channel.id, type = 1) => {
		const response = await harness.requestJson({
			method: 'PUT',
			path: `/channels/${channelId}/permissions/${id}`,
			headers: {authorization: group.owner.token, 'X-Fluxer-Features': 'soundboard_permission'},
			body: {type, allow: '0', deny: String(permission)},
		});
		if (response.status !== 204) throw new Error(`overwrite failed: ${response.status}`);
	};
	return {...group, outsider, channel, gateway, sender, sound, play, picker, deny};
}
