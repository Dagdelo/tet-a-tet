// SPDX-License-Identifier: AGPL-3.0-or-later

import {createChannelID} from '@app/api/BrandedTypes';
import {GatewayRpcClient} from '@app/api/infrastructure/GatewayRpcClient';
import {GatewayService} from '@app/api/infrastructure/GatewayService';
import {afterEach, describe, expect, it, vi} from 'vitest';

function serviceWithStates(voiceStates: Array<Record<string, unknown>>): GatewayService {
	const call = vi.fn().mockResolvedValue({voice_states: voiceStates});
	vi.spyOn(GatewayRpcClient, 'getInstance').mockReturnValue({call} as unknown as GatewayRpcClient);
	return new GatewayService();
}

describe('GatewayService voice state flags', () => {
	afterEach(() => vi.restoreAllMocks());

	it('maps flags and preserves routing IDs', async () => {
		const service = serviceWithStates([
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
		]);
		expect(await service.getVoiceStatesForChannel({channelId: createChannelID(2n)})).toEqual({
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
	});

	it('leaves omitted flags undefined', async () => {
		const service = serviceWithStates([{connection_id: 'connection', user_id: '1', channel_id: '2'}]);
		const {voiceStates} = await service.getVoiceStatesForChannel({channelId: createChannelID(2n)});
		expect(voiceStates[0]).toMatchObject({selfDeaf: undefined, deaf: undefined, mute: undefined, suppress: undefined});
	});

	it('preserves 100 connections for one user in order', async () => {
		const states = Array.from({length: 100}, (_, index) => ({
			connection_id: `connection-${index}`,
			user_id: '1',
			channel_id: '2',
			self_deaf: index % 2 === 0,
		}));
		const service = serviceWithStates(states);
		const {voiceStates} = await service.getVoiceStatesForChannel({channelId: createChannelID(2n)});
		expect(voiceStates).toEqual(
			states.map((state) => ({
				connectionId: state.connection_id,
				userId: '1',
				channelId: '2',
				selfDeaf: state.self_deaf,
			})),
		);
	});
});
