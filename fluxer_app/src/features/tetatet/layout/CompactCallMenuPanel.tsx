// SPDX-License-Identifier: AGPL-3.0-or-later

import {Link} from '@app/features/platform/components/router/RouterReact';
import styles from '@app/features/tetatet/layout/DirectMessageStrip.module.css';
import type {ReactNode} from 'react';

interface CompactCallMenuPanelProps {
	label: string;
	jumpLabel: string;
	route: string;
	controls: ReactNode;
	details: ReactNode;
	onNavigate: () => void;
}

/** The call menu body: the way back to the call, the participant controls and the connection details. */
export function CompactCallMenuPanel({
	label,
	jumpLabel,
	route,
	controls,
	details,
	onNavigate,
}: CompactCallMenuPanelProps) {
	return (
		<div
			className={styles.callMenu}
			role="dialog"
			aria-label={label}
			data-flx="tetatet.layout.compact-call-menu-panel.call-menu"
		>
			<Link
				to={route}
				className={styles.callMenuLink}
				aria-label={jumpLabel}
				onClick={onNavigate}
				data-flx="tetatet.layout.compact-call-menu-panel.link"
			>
				{jumpLabel}
			</Link>
			<div className={styles.callMenuSection} data-flx="tetatet.layout.compact-call-menu-panel.controls">
				{controls}
			</div>
			<div className={styles.callMenuSection} data-flx="tetatet.layout.compact-call-menu-panel.details">
				{details}
			</div>
		</div>
	);
}
