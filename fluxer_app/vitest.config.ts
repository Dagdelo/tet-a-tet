// SPDX-License-Identifier: AGPL-3.0-or-later

import {defineConfig} from 'vitest/config';

export default defineConfig({
	resolve: {tsconfigPaths: true},
	test: {
		environment: 'node',
		// Config.ts needs a build channel at import time. CI's test job sets none, so the tests set one.
		env: {BUILD_CHANNEL: 'development', BUILD_VERSION: '0'},
		include: ['src/**/*.test.ts'],
		// Vitest replaces CSS imports with an empty string unless they are listed here; the
		// bundled themes are imported with ?raw and their text is what the tests check.
		css: {include: [/\/src\/features\/theme\/bundled\/[^/]+\.css/]},
	},
});
