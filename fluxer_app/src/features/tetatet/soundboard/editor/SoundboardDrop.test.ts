// SPDX-License-Identifier: AGPL-3.0-or-later

import {dragCarriesFiles, pickDroppedFile} from '@app/features/tetatet/soundboard/editor/SoundboardDrop';
import {soundboardEmojiFromPicker} from '@app/features/tetatet/soundboard/editor/SoundboardEmoji';
import {describe, expect, it, vi} from 'vitest';

const fileItem = (file: File, isDirectory = false) => ({
	kind: 'file',
	getAsFile: () => file,
	webkitGetAsEntry: () => ({isDirectory}),
});
const textItem = () => ({kind: 'string', getAsFile: vi.fn(() => null)});
const a = new File([new Uint8Array(4)], 'a.wav');
const b = new File([new Uint8Array(4)], 'b.wav');

describe('pickDroppedFile', () => {
	it('uses only the first file of several', () => {
		expect(pickDroppedFile({items: [fileItem(a), fileItem(b)]})).toBe(a);
	});
	it('ignores non-file items such as dragged text', () => {
		const text = textItem();
		expect(pickDroppedFile({items: [text, fileItem(b)]})).toBe(b);
		expect(text.getAsFile).not.toHaveBeenCalled();
		expect(pickDroppedFile({items: [text]})).toBeNull();
	});
	it('skips folders', () => {
		expect(pickDroppedFile({items: [fileItem(a, true), fileItem(b)]})).toBe(b);
		expect(pickDroppedFile({items: [fileItem(a, true)]})).toBeNull();
	});
	it('falls back to the files list when items are missing', () => {
		expect(pickDroppedFile({files: [a, b]})).toBe(a);
		expect(pickDroppedFile({files: []})).toBeNull();
	});
	it('handles a missing transfer', () => {
		expect(pickDroppedFile(null)).toBeNull();
		expect(pickDroppedFile({})).toBeNull();
	});
	it('works without the entry API', () => {
		expect(pickDroppedFile({items: [{kind: 'file', getAsFile: () => a}]})).toBe(a);
	});
});

describe('dragCarriesFiles', () => {
	it('is true only for file drags', () => {
		expect(dragCarriesFiles({types: ['Files']})).toBe(true);
		expect(dragCarriesFiles({types: ['text/plain']})).toBe(false);
		expect(dragCarriesFiles(null)).toBe(false);
	});
});

describe('dropped files share the chooser validation path', () => {
	it('is the same flow.selectFile entry, which runs decodeSoundboardSource and its checks', async () => {
		const {checkSoundboardFile} = await import('@app/features/tetatet/soundboard/editor/SoundboardFileValidation');
		const dropped = pickDroppedFile({items: [fileItem(new File(['plain text'], 'x.mp3', {type: 'audio/mpeg'}))]});
		expect(dropped).not.toBeNull();
		expect(await checkSoundboardFile(dropped!)).toBe('not_audio');
	});
});

describe('soundboardEmojiFromPicker', () => {
	it('stores the unicode characters themselves', () => {
		expect(soundboardEmojiFromPicker({surrogates: '\u{1F389}'})).toBe('\u{1F389}');
		expect(soundboardEmojiFromPicker({surrogates: '\u{1F44D}\u{1F3FD}'})).toBe('\u{1F44D}\u{1F3FD}');
	});
	it('rejects a custom guild emoji, which has no surrogates', () => {
		expect(soundboardEmojiFromPicker({})).toBeNull();
		expect(soundboardEmojiFromPicker({surrogates: ''})).toBeNull();
		expect(soundboardEmojiFromPicker({surrogates: null})).toBeNull();
	});
	it('rejects a value longer than the schema allows', () => {
		expect(soundboardEmojiFromPicker({surrogates: 'x'.repeat(33)})).toBeNull();
		expect(soundboardEmojiFromPicker({surrogates: 'x'.repeat(32)})).toHaveLength(32);
	});
	it('produces a value the request schema accepts', async () => {
		const {SoundboardSoundCreateRequest} = await import('@fluxer/schema/src/domains/tetatet/SoundboardSchemas');
		const emoji = soundboardEmojiFromPicker({surrogates: '\u{1F3B5}'});
		expect(SoundboardSoundCreateRequest.safeParse({name: 'a', emoji, audio: 'AAAA'}).success).toBe(true);
	});
});
