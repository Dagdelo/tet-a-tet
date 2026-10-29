// SPDX-License-Identifier: AGPL-3.0-or-later

import {describe, expect, it, vi} from 'vitest';

vi.mock('@app/features/app/state/RuntimeConfig', () => ({
	default: {
		webAppEndpoint: 'https://chat.tetatet.app.br',
		marketingEndpoint: '',
		apiPublicEndpoint: 'https://chat.tetatet.app.br/api',
		inviteEndpoint: '',
		giftEndpoint: '',
		mediaEndpoint: '',
		staticCdnEndpoint: '',
		appPublic: {branding: {trusted_domains: []}},
	},
}));
vi.mock('@app/features/user/state/UserSettings', () => ({
	default: {trustedDomains: [], trustAllDomains: () => false, saveSettings: vi.fn()},
}));

const {default: TrustedDomain} = await import('@app/features/trusted_domain/state/TrustedDomain');

describe('built-in trusted domains', () => {
	it('trusts tetatet.app.br and its subdomains', () => {
		expect(TrustedDomain.isTrustedDomain('tetatet.app.br')).toBe(true);
		expect(TrustedDomain.isTrustedDomain('www.tetatet.app.br')).toBe(true);
		expect(TrustedDomain.isTrustedDomain('chat.tetatet.app.br')).toBe(true);
	});

	it('does not trust look-alike hosts', () => {
		expect(TrustedDomain.isTrustedDomain('tetatet.app.br.example.com')).toBe(false);
		expect(TrustedDomain.isTrustedDomain('eviltetatet.app.br')).toBe(false);
		expect(TrustedDomain.isTrustedDomain('example.com')).toBe(false);
	});
});
