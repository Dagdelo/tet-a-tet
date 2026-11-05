// SPDX-License-Identifier: AGPL-3.0-or-later

import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

describe('entrance sound trimmer wiring', () => {
	const trimmer = readFileSync(
		new URL('../../voice/components/EntranceSoundTrimmerModal.tsx', import.meta.url),
		'utf8',
	);

	it('shows the gain control', () => {
		expect(trimmer).toContain('<EntranceSoundGainControl');
		expect(trimmer).toContain('onChange={handleGainChange}');
	});

	it('saves through the same render the preview uses, with the current gain', () => {
		expect(trimmer).toContain('renderEntranceSoundSlice({');
		expect(trimmer).toMatch(/renderEntranceSoundSlice\(\{[^}]*gainDb,/s);
		expect(trimmer).not.toContain('encodeAudioBufferSliceToWav');
	});

	it('changes the gain of the playing preview instead of restarting it', () => {
		const handler = trimmer.slice(trimmer.indexOf('const handleGainChange'), trimmer.indexOf('const togglePlayback'));
		expect(handler).toContain('previewRef.current?.setGain(next)');
		expect(handler).not.toContain('startPlayback');
		expect(handler).not.toContain('stopPlayback');
	});
});
