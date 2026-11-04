// SPDX-License-Identifier: AGPL-3.0-or-later

import styles from '@app/features/tetatet/layout/DirectMessageStrip.module.css';
import {DmListToggle} from '@app/features/tetatet/layout/DmListToggle';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {clsx} from 'clsx';
import type {ReactNode} from 'react';

export interface StripRow {
	id: string;
	name: string;
	selected: boolean;
	unread: boolean;
	mention: boolean;
	avatar: ReactNode;
	onSelect: () => void;
}

interface DirectMessageStripViewProps {
	label: string;
	unreadLabel: string;
	rows: ReadonlyArray<StripRow>;
}

export function DirectMessageStripView({label, unreadLabel, rows}: DirectMessageStripViewProps) {
	return (
		<nav className={styles.strip} aria-label={label} data-flx="tetatet.layout.direct-message-strip-view.strip">
			<DmListToggle expanded={false} data-flx="tetatet.layout.direct-message-strip-view.dm-list-toggle" />
			<div className={styles.rows} data-flx="tetatet.layout.direct-message-strip-view.rows">
				{rows.map((row) => (
					<Tooltip
						key={row.id}
						text={row.name}
						position="right"
						data-flx="tetatet.layout.direct-message-strip-view.tooltip"
					>
						<button
							type="button"
							className={styles.row}
							aria-label={row.unread ? `${row.name}, ${unreadLabel}` : row.name}
							aria-current={row.selected ? 'page' : undefined}
							onClick={row.onSelect}
							data-flx="tetatet.layout.direct-message-strip-view.row.select"
						>
							<span
								className={clsx(styles.avatar, row.selected && styles.avatarSelected)}
								data-flx="tetatet.layout.direct-message-strip-view.avatar"
							>
								{row.avatar}
								{row.unread && (
									<span
										className={clsx(styles.unreadDot, row.mention && styles.mentionDot)}
										data-unread-dot="true"
										aria-hidden="true"
										data-flx="tetatet.layout.direct-message-strip-view.unread-dot"
									/>
								)}
							</span>
						</button>
					</Tooltip>
				))}
			</div>
		</nav>
	);
}
