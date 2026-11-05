// SPDX-License-Identifier: AGPL-3.0-or-later
import {createTestAccount} from '@app/api/auth/tests/AuthTestUtils';
import {addMemberRole, createChannel, createRole, setupTestGuildWithMembers} from '@app/api/guild/tests/GuildTestUtils';
import type {ApiTestHarness} from '@app/api/test/ApiTestHarness';
import {Permissions} from '@fluxer/constants/src/ChannelConstants';
import {makeTestWav} from './SoundboardWavFixtures';
export async function setupSoundboardGuild(harness: ApiTestHarness) {
	const {owner, members, guild} = await setupTestGuildWithMembers(harness, 5);
	for (const [index, bit] of [
		Permissions.CREATE_EXPRESSIONS,
		Permissions.MANAGE_EXPRESSIONS,
		Permissions.MANAGE_GUILD,
		Permissions.ADMINISTRATOR,
	].entries()) {
		const role = await createRole(harness, owner.token, guild.id, {name: `sound-${index}`, permissions: String(bit)});
		await addMemberRole(harness, owner.token, guild.id, members[index].userId, role.id);
	}
	const outsider = await createTestAccount(harness);
	const channel = await createChannel(harness, owner.token, guild.id, 'soundboard-voice', 2);
	return {
		owner,
		creator: members[0],
		manager: members[1],
		governor: members[2],
		admin: members[3],
		plain: members[4],
		outsider,
		guild,
		channel,
	};
}
let sequence = 0;
export function uploadGuildSound(harness: ApiTestHarness, token: string, guildId: string, opts: {name?: string} = {}) {
	sequence++;
	return harness.requestJson({
		path: `/tetatet/soundboard/guilds/${guildId}/sounds`,
		method: 'POST',
		headers: {authorization: token},
		body: {
			name: opts.name ?? 'sound',
			audio: Buffer.from(
				makeTestWav({sampleRate: 48000, durationMs: 200, amplitude: 0.01 + (sequence % 900) / 1000}),
			).toString('base64'),
		},
	});
}
export function listAuditEntries(harness: ApiTestHarness, ownerToken: string, guildId: string, actionType: number) {
	return harness.requestJson({
		path: `/guilds/${guildId}/audit-logs?action_type=${actionType}`,
		headers: {authorization: ownerToken},
	});
}

export function suggestGuildSound(
	harness: ApiTestHarness,
	token: string,
	guildId: string,
	channelId: string,
	opts: {name?: string; audio?: string} = {},
) {
	sequence++;
	return harness.requestJson({
		path: `/tetatet/soundboard/guilds/${guildId}/suggestions`,
		method: 'POST',
		headers: {authorization: token},
		body: {
			channel_id: channelId,
			name: opts.name ?? 'suggestion',
			audio:
				opts.audio ??
				Buffer.from(
					makeTestWav({sampleRate: 48000, durationMs: 200, amplitude: 0.01 + (sequence % 900) / 1000}),
				).toString('base64'),
		},
	});
}
export function setSuggestionsAllowed(
	harness: ApiTestHarness,
	governorToken: string,
	guildId: string,
	allowed: boolean,
) {
	return harness.requestJson({
		path: `/tetatet/soundboard/guilds/${guildId}/policy`,
		method: 'PATCH',
		headers: {authorization: governorToken},
		body: {allow_suggestions: allowed},
	});
}
