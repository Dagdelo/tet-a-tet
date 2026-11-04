// SPDX-License-Identifier: AGPL-3.0-or-later

import {i18n} from '@lingui/core';
import {configure} from 'mobx';
import {beforeAll, describe, expect, it, vi} from 'vitest';

// #201: a user update check on the sign-in page crashed the renderer with
// "[MobX] Cycle detected in computation RuntimeConfig.productName".
vi.stubEnv('BUILD_CHANNEL', 'development');
// The same MobX settings as src/index.tsx.
configure({disableErrorBoundaries: true, enforceActions: 'observed'});

interface PushedModal {
	props: {description?: string};
}

const renders: Array<() => PushedModal> = [];
vi.mock('@app/features/ui/commands/ModalCommands', () => ({
	modal: (render: () => PushedModal) => render,
	pushWithKey: (render: () => PushedModal) => {
		renders.push(render);
	},
}));
vi.mock('@app/features/app/components/dialogs/ConfirmModal', () => ({ConfirmModal: () => null}));
vi.mock('@lingui/core/macro', () => ({msg: (descriptor: unknown) => descriptor}));

const {default: RuntimeConfig} = await import('@app/features/app/state/RuntimeConfig');
const modals = await import('@app/features/updater/commands/UpdaterModalCommands');

function lastDescription(): string | undefined {
	const render = renders.at(-1);
	if (render == null) throw new Error('no modal was pushed');
	return render().props.description;
}

describe('updater modals before an instance runtime is active', () => {
	beforeAll(() => {
		i18n.loadAndActivate({locale: 'en-US', messages: {}});
	});

	it('render every body that names the product without throwing', () => {
		expect(RuntimeConfig.getSnapshotOrNull()).toBeNull();
		modals.pushManagedShellUpdateModal({version: '1.2.1', flatpakAppId: null});
		expect(lastDescription()).toBe(
			'tetatet 1.2.1 is available. Update it with your package manager, or download the new version.',
		);
		modals.pushManagedShellUpdateModal({version: '1.2.1', flatpakAppId: 'br.app.tetatet'});
		expect(lastDescription()).toContain('tetatet 1.2.1');
		modals.pushManagedShellUpdateModal({version: null, flatpakAppId: null});
		expect(lastDescription()).toContain('Update tetatet');
		modals.pushUpdateAvailableModal('1.2.1', () => undefined);
		expect(lastDescription()).toContain('to update tetatet');
		modals.pushUpdateAvailableModal(null, () => undefined);
		expect(lastDescription()).toContain('to update tetatet');
		modals.pushDesktopUpdateAvailableModal(() => undefined);
		expect(lastDescription()).toContain('tetatet closes');
		modals.pushUnsupportedUpdateModal('managed-package');
		expect(lastDescription()).toContain('Update tetatet');
		modals.pushUnsupportedUpdateModal('platform');
		expect(lastDescription()).toContain('inside tetatet');
		modals.pushUpdateCheckFailedModal();
		expect(() => renders.at(-1)?.()).not.toThrow();
	});

	// Runs last: it leaves RuntimeConfig.productName broken for the rest of the file.
	it('one failed RuntimeConfig.productName read breaks every later read', () => {
		expect(() => RuntimeConfig.productName).toThrow('No instance runtime is active');
		expect(() => RuntimeConfig.productName).toThrow(/Cycle detected in computation .*productName/);
	});
});
