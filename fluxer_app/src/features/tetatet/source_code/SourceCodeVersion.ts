// SPDX-License-Identifier: AGPL-3.0-or-later

export const SOURCE_CODE_URL = 'https://tetatet.app.br/about#codigo-fonte';

export function sourceCodeVersion(value: string | undefined): string {
	return value && /^v\d+\.\d+\.\d+$/u.test(value) ? value : 'dev';
}
