// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/tetatet/licences/LicencesLink.module.css';
import {LICENCES_DESCRIPTOR} from '@app/features/tetatet/licences/LicencesMessages';
import {openLicencesModal} from '@app/features/tetatet/licences/LicencesModal';
import {useLingui} from '@lingui/react/macro';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';

interface LicencesLinkProps {
	className?: string;
}

export const LicencesLink = observer(({className}: LicencesLinkProps) => {
	const {i18n} = useLingui();
	return (
		<button
			type="button"
			className={clsx(styles.link, className)}
			onClick={openLicencesModal}
			data-flx="tetatet.licences.licences-link.button.open-licences-modal"
		>
			{i18n._(LICENCES_DESCRIPTOR)}
		</button>
	);
});
