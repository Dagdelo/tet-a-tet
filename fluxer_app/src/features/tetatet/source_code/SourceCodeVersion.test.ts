// SPDX-License-Identifier: AGPL-3.0-or-later

import {SOURCE_CODE_URL, sourceCodeVersion} from '@app/features/tetatet/source_code/SourceCodeVersion';
import {describe, expect, it} from 'vitest';

describe('sourceCodeVersion', () => {
	it('keeps a release version, which names the archive on pkgs', () => {
		expect(sourceCodeVersion('v1.2.0')).toBe('v1.2.0');
	});

	it('shows dev for local builds and unexpected values', () => {
		expect(sourceCodeVersion(undefined)).toBe('dev');
		expect(sourceCodeVersion('dev')).toBe('dev');
		expect(sourceCodeVersion('1.2.0')).toBe('dev');
		expect(sourceCodeVersion('2026.1102.0')).toBe('dev');
	});

	it('links the source offer', () => {
		expect(SOURCE_CODE_URL).toBe('https://tetatet.app.br/about#codigo-fonte');
	});
});
