// SPDX-License-Identifier: AGPL-3.0-or-later

import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	flag: {on: true},
	ensureContext: vi.fn(),
	ensureSample: vi.fn(),
	media: {
		connected: true,
		channelId: '300' as string | null,
		guildId: '700' as string | null,
		connectionId: 'conn-1' as string | null,
	},
}));

vi.mock('@app/features/tetatet/soundboard/state/SoundboardSessionSync', () => ({
	startSoundboardSessionSync: vi.fn(),
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardFlag', () => ({isSoundboardEnabled: () => mocks.flag.on}));
vi.mock('@app/features/tetatet/soundboard/playback/SoundboardPlaybackEngine', () => ({
	default: {ensureContext: mocks.ensureContext},
}));
vi.mock('@app/features/tetatet/soundboard/state/SoundboardServerClock', () => ({
	default: {ensureSample: mocks.ensureSample},
}));
vi.mock('@app/features/voice/engine/MediaEngineFacade', () => ({default: mocks.media}));
vi.mock('@app/features/permissions/state/Permission', () => ({default: {can: vi.fn()}}));
vi.mock('@app/features/tetatet/soundboard/picker/SoundboardPickerSheet', () => ({SoundboardPickerSheet: () => null}));
vi.mock('@app/features/tetatet/soundboard/picker/SoundboardToggle', () => ({
	isSoundboardAnchor: () => false,
	registerSoundboardAnchor: () => () => {},
	toggleSoundboardPicker: () => {},
}));
vi.mock('@app/features/ui/focus_ring/FocusRing', () => ({default: () => null}));
vi.mock('@app/features/ui/state/MobileLayout', () => ({default: {isMobileLayout: () => false}}));
vi.mock('@app/features/ui/tooltip/Tooltip', () => ({Tooltip: () => null}));
vi.mock('@lingui/react/macro', () => ({useLingui: () => ({i18n: {_: () => ''}})}));
vi.mock('@phosphor-icons/react', () => ({MusicNotesIcon: () => null}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({SOUNDBOARD_TITLE_DESCRIPTOR: {id: 'title'}}));

import {shouldRenderSoundboardButton} from '@app/features/tetatet/soundboard/picker/SoundboardButton';
import {
	resetSoundboardCallSession,
	startSoundboardCallSession,
} from '@app/features/tetatet/soundboard/playback/SoundboardCallSession';

describe('shouldRenderSoundboardButton', () => {
	const base = {flag: true, connected: true, guildId: null as string | null, canUseSoundboard: false};

	it('renders in a connected DM call', () => {
		expect(shouldRenderSoundboardButton(base)).toBe(true);
	});

	it('renders in a guild call with the permission and not without it', () => {
		expect(shouldRenderSoundboardButton({...base, guildId: '700', canUseSoundboard: true})).toBe(true);
		expect(shouldRenderSoundboardButton({...base, guildId: '700', canUseSoundboard: false})).toBe(false);
	});

	it('does not render when disconnected or with the flag off', () => {
		expect(shouldRenderSoundboardButton({...base, connected: false})).toBe(false);
		expect(shouldRenderSoundboardButton({...base, flag: false})).toBe(false);
	});
});

describe('startSoundboardCallSession in guild calls', () => {
	beforeEach(() => {
		mocks.ensureContext.mockReset();
		mocks.ensureSample.mockReset();
		mocks.flag.on = true;
		Object.assign(mocks.media, {connected: true, channelId: '300', guildId: '700', connectionId: 'conn-1'});
		resetSoundboardCallSession();
	});

	it('runs without any permission check and only once per channel and connection', () => {
		startSoundboardCallSession();
		startSoundboardCallSession();
		expect(mocks.ensureContext).toHaveBeenCalledTimes(1);
		expect(mocks.ensureSample).toHaveBeenCalledTimes(1);
	});

	it('runs again after moving to a second channel', () => {
		startSoundboardCallSession();
		mocks.media.channelId = '301';
		startSoundboardCallSession();
		expect(mocks.ensureContext).toHaveBeenCalledTimes(2);
	});

	it('does nothing with the flag off or when disconnected', () => {
		mocks.flag.on = false;
		startSoundboardCallSession();
		mocks.flag.on = true;
		mocks.media.connected = false;
		startSoundboardCallSession();
		expect(mocks.ensureContext).not.toHaveBeenCalled();
	});
});
