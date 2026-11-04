// SPDX-License-Identifier: AGPL-3.0-or-later

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

interface State {
	user_id: string;
	channel_id: string | null;
	guild_id: string | null;
	connection_id: string;
}

const mocks = vi.hoisted(() => {
	const states = new Map<string, State>();
	return {
		states,
		playOneShot: vi.fn(async (_sound: string, _signal?: AbortSignal) => true),
		playSound: vi.fn(),
		engine: {
			connected: true,
			channelId: 'channel-1' as string | null,
			connectionId: 'conn-mine' as string | null,
			isVoiceConnectionIgnored: () => false,
			getVoiceStateByConnectionId: (connectionId: string) => states.get(connectionId) ?? null,
			getAllVoiceStatesInChannel: () => ({}),
			handleGatewayVoiceStateUpdate: (_guildId: string | null, state: State) => {
				states.set(state.connection_id, state);
			},
		},
	};
});

vi.mock('@app/features/notification/utils/SoundUtils', () => ({
	SoundType: {UserJoin: 'UserJoin', UserLeave: 'UserLeave'},
}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug(): void {}
		info(): void {}
		warn(): void {}
		error(): void {}
	},
}));
vi.mock('@app/features/ui/commands/SoundCommands', () => ({
	playOneShotSoundImmediatelyBypassingSelfDeafened: mocks.playOneShot,
	playSoundBypassingSelfDeafened: mocks.playSound,
}));
vi.mock('@app/features/voice/state/VoiceRegionTeleport', () => ({
	default: {shouldSuppressRejoinSounds: () => false},
}));
vi.mock('@app/features/member/state/GuildMembers', () => ({default: {hydrateIfMissing: () => {}}}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({default: mocks.engine}));

function join(userId: string, connectionId: string, channelId = 'channel-1'): State {
	return {user_id: userId, channel_id: channelId, guild_id: 'guild-1', connection_id: connectionId};
}

async function dispatch(state: State): Promise<void> {
	const {handleVoiceStateUpdate} = await import('@app/features/voice/events/VoiceStateUpdate');
	handleVoiceStateUpdate(state, {} as never);
	await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
	mocks.states.clear();
	mocks.playOneShot.mockClear();
	mocks.playSound.mockClear();
});

afterEach(() => {
	vi.useRealTimers();
});

describe('gateway join chime', () => {
	it('plays once for another participant joining the channel', async () => {
		await dispatch(join('2002', 'conn-other'));
		await dispatch(join('2002', 'conn-other'));
		expect(mocks.playOneShot).toHaveBeenCalledOnce();
		expect(mocks.playOneShot.mock.calls[0]?.[0]).toBe('UserJoin');
	});

	it('leaves the joining participant to the room connection path', async () => {
		await dispatch(join('1001', 'conn-mine'));
		expect(mocks.playOneShot).not.toHaveBeenCalled();
	});

	it('plays for the same user joining from another connection', async () => {
		await dispatch(join('1001', 'conn-second-device'));
		expect(mocks.playOneShot).toHaveBeenCalledOnce();
	});

	it('plays the leave sound when another participant leaves', async () => {
		await dispatch(join('2002', 'conn-other'));
		await dispatch({...join('2002', 'conn-other'), channel_id: null});
		expect(mocks.playSound).toHaveBeenCalledWith('UserLeave');
	});
});
