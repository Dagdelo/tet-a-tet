// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {type LicenceEntry, type LicenceIndex, loadLicenceIndex} from '@app/features/tetatet/licences/LicenceIndex';
import {
	LICENCES_APP_DESCRIPTOR,
	LICENCES_APP_TEXT_DESCRIPTOR,
	LICENCES_BUNDLED_HEADING_DESCRIPTOR,
	LICENCES_DESCRIPTOR,
	LICENCES_DESKTOP_BODY_DESCRIPTOR,
	LICENCES_DESKTOP_HEADING_DESCRIPTOR,
	LICENCES_LOAD_ERROR_DESCRIPTOR,
	LICENCES_NO_FILE_DESCRIPTOR,
	LICENCES_THIRD_PARTY_BODY_DESCRIPTOR,
	LICENCES_THIRD_PARTY_HEADING_DESCRIPTOR,
} from '@app/features/tetatet/licences/LicencesMessages';
import styles from '@app/features/tetatet/licences/LicencesModal.module.css';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {Spinner} from '@app/features/ui/components/Spinner';
import {isDesktop} from '@app/features/ui/utils/NativeUtils';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useEffect, useState} from 'react';

type LoadState = {status: 'loading'} | {status: 'ready'; index: LicenceIndex} | {status: 'error'};

function useLicenceIndex(): LoadState {
	const [state, setState] = useState<LoadState>({status: 'loading'});
	useEffect(() => {
		let mounted = true;
		loadLicenceIndex()
			.then((index) => {
				if (mounted) setState(index ? {status: 'ready', index} : {status: 'error'});
			})
			.catch(() => {
				if (mounted) setState({status: 'error'});
			});
		return () => {
			mounted = false;
		};
	}, []);
	return state;
}

interface LicenceEntryRowProps {
	entry: LicenceEntry;
	texts: Record<string, string>;
}

// The texts render only once a row is opened, so the list of several hundred packages stays light.
const LicenceEntryRow = observer(({entry, texts}: LicenceEntryRowProps) => {
	const {i18n} = useLingui();
	const [open, setOpen] = useState(false);
	const body = entry.texts
		.map((id) => texts[id])
		.filter(Boolean)
		.join('\n\n');
	return (
		<li className={styles.entry} data-flx="tetatet.licences.licences-modal.entry">
			<details
				onToggle={(event) => setOpen(event.currentTarget.open)}
				data-flx="tetatet.licences.licences-modal.details.set-open"
			>
				<summary className={styles.summary} data-flx="tetatet.licences.licences-modal.summary">
					<span className={styles.name} data-flx="tetatet.licences.licences-modal.name">
						{entry.version ? `${entry.name} ${entry.version}` : entry.name}
					</span>
					{entry.license ? (
						<span className={styles.meta} data-flx="tetatet.licences.licences-modal.meta">
							{entry.license}
						</span>
					) : null}
				</summary>
				{open ? (
					<pre className={styles.text} data-flx="tetatet.licences.licences-modal.text">
						{body || i18n._(LICENCES_NO_FILE_DESCRIPTOR)}
					</pre>
				) : null}
			</details>
		</li>
	);
});

interface LicenceListProps {
	entries: Array<LicenceEntry>;
	texts: Record<string, string>;
}

const LicenceList = observer(({entries, texts}: LicenceListProps) => (
	<ul className={styles.list} data-flx="tetatet.licences.licences-modal.list">
		{entries.map((entry) => (
			<LicenceEntryRow
				key={`${entry.name}@${entry.version ?? ''}`}
				entry={entry}
				texts={texts}
				data-flx="tetatet.licences.licences-modal.licence-entry-row"
			/>
		))}
	</ul>
));

export const LicencesModal = observer(() => {
	const {i18n} = useLingui();
	const state = useLicenceIndex();
	return (
		<Modal.Root size="large" data-flx="tetatet.licences.licences-modal.modal-root">
			<Modal.Header title={i18n._(LICENCES_DESCRIPTOR)} data-flx="tetatet.licences.licences-modal.modal-header" />
			<Modal.Content data-flx="tetatet.licences.licences-modal.modal-content">
				<Modal.ContentLayout data-flx="tetatet.licences.licences-modal.modal-content-layout">
					<section className={styles.section} data-flx="tetatet.licences.licences-modal.section">
						<p className={styles.body} data-flx="tetatet.licences.licences-modal.body">
							{i18n._(LICENCES_APP_DESCRIPTOR)}
						</p>
						{state.status === 'ready' ? (
							<LicenceList
								entries={[
									{
										name: i18n._(LICENCES_APP_TEXT_DESCRIPTOR),
										license: state.index.app.license,
										texts: [state.index.app.text],
									},
								]}
								texts={state.index.texts}
								data-flx="tetatet.licences.licences-modal.licence-list"
							/>
						) : null}
					</section>
					{state.status === 'loading' ? (
						<div className={styles.status} data-flx="tetatet.licences.licences-modal.status">
							<Spinner data-flx="tetatet.licences.licences-modal.spinner" />
						</div>
					) : null}
					{state.status === 'error' ? (
						<p className={styles.status} role="alert" data-flx="tetatet.licences.licences-modal.status--2">
							{i18n._(LICENCES_LOAD_ERROR_DESCRIPTOR)}
						</p>
					) : null}
					{state.status === 'ready' ? (
						<>
							<section className={styles.section} data-flx="tetatet.licences.licences-modal.section--2">
								<h2 className={styles.heading} data-flx="tetatet.licences.licences-modal.heading">
									{i18n._(LICENCES_THIRD_PARTY_HEADING_DESCRIPTOR)}
								</h2>
								<p className={styles.body} data-flx="tetatet.licences.licences-modal.body--2">
									{i18n._(LICENCES_THIRD_PARTY_BODY_DESCRIPTOR)}
								</p>
								<LicenceList
									entries={state.index.packages}
									texts={state.index.texts}
									data-flx="tetatet.licences.licences-modal.licence-list--2"
								/>
							</section>
							<section className={styles.section} data-flx="tetatet.licences.licences-modal.section--3">
								<h2 className={styles.heading} data-flx="tetatet.licences.licences-modal.heading--2">
									{i18n._(LICENCES_BUNDLED_HEADING_DESCRIPTOR)}
								</h2>
								<LicenceList
									entries={state.index.bundled}
									texts={state.index.texts}
									data-flx="tetatet.licences.licences-modal.licence-list--3"
								/>
							</section>
						</>
					) : null}
					{isDesktop() ? (
						<section className={styles.section} data-flx="tetatet.licences.licences-modal.section--4">
							<h2 className={styles.heading} data-flx="tetatet.licences.licences-modal.heading--3">
								{i18n._(LICENCES_DESKTOP_HEADING_DESCRIPTOR)}
							</h2>
							<p className={styles.body} data-flx="tetatet.licences.licences-modal.body--3">
								{i18n._(LICENCES_DESKTOP_BODY_DESCRIPTOR)}
							</p>
						</section>
					) : null}
				</Modal.ContentLayout>
			</Modal.Content>
		</Modal.Root>
	);
});

export function openLicencesModal(): void {
	ModalCommands.push(modal(() => <LicencesModal data-flx="tetatet.licences.open-licences-modal.licences-modal" />));
}
