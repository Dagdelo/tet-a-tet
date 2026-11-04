// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID, createGuildID} from '@app/api/BrandedTypes';
import {GatewayRpcClient} from '@app/api/infrastructure/GatewayRpcClient';
import {GatewayService} from '@app/api/infrastructure/GatewayService';
import {afterEach, describe, expect, it, vi} from 'vitest';

describe('GatewayService guild voice state flags', () => {
	afterEach(() => vi.restoreAllMocks());

	it('passes the guild ID and maps the roster flags and routing IDs', async () => {
		const call = vi.fn().mockResolvedValue({
			voice_states: [
				{
					connection_id: 'connection',
					user_id: '1',
					channel_id: '2',
					region_id: 'region',
					server_id: 'server',
					self_deaf: true,
					deaf: false,
					mute: true,
					suppress: false,
				},
			],
		});
		vi.spyOn(GatewayRpcClient, 'getInstance').mockReturnValue({call} as unknown as GatewayRpcClient);
		const service = new GatewayService();
		expect(
			await service.getVoiceStatesForChannel({guildId: createGuildID(3n), channelId: createChannelID(2n)}),
		).toEqual({
			voiceStates: [
				{
					connectionId: 'connection',
					userId: '1',
					channelId: '2',
					regionId: 'region',
					serverId: 'server',
					selfDeaf: true,
					deaf: false,
					mute: true,
					suppress: false,
				},
			],
		});
		expect(call).toHaveBeenCalledWith('voice.get_voice_states_for_channel', {guild_id: '3', channel_id: '2'});
	});
});
