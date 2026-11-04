// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/tetatet/source_code/SourceCodeLink.module.css';
import {SOURCE_CODE_URL, sourceCodeVersion} from '@app/features/tetatet/source_code/SourceCodeVersion';
import {msg} from '@lingui/core/macro';
import {useLingui} from '@lingui/react/macro';

const SOURCE_CODE_DESCRIPTOR = msg({
	message: 'Source code {version}',
	comment:
		'Link under the build info in settings to the page with the source archive of each release. {version} is the running release, such as "v1.2.0", which names the archive.',
});

export function SourceCodeLink() {
	const {i18n} = useLingui();
	return (
		<a
			href={SOURCE_CODE_URL}
			target="_blank"
			rel="noopener noreferrer"
			className={styles.link}
			data-flx="tetatet.source-code.link"
		>
			{i18n._(SOURCE_CODE_DESCRIPTOR, {version: sourceCodeVersion(import.meta.env.TETATET_VERSION)})}
		</a>
	);
}
