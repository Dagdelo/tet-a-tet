// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	WATCH_PARTY_MESH_DESCRIPTOR,
	WATCH_PARTY_OPEN_CALL_VIEW_DESCRIPTOR,
	WATCH_PARTY_UNSUPPORTED_DESCRIPTOR,
	WATCH_TOGETHER_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyRuntime, {ensureWatchPartyRuntime} from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {WatchPartyStartModal} from '@app/features/tetatet/watch_party/WatchPartyStartModal';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import FocusRing from '@app/features/ui/focus_ring/FocusRing';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {useLingui} from '@lingui/react/macro';
import {MonitorPlayIcon} from '@phosphor-icons/react';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useEffect} from 'react';

export const WatchPartyButton = observer(({className, iconClassName}: {className?: string; iconClassName?: string}) => {
	const {i18n} = useLingui();
	useEffect(() => {
		ensureWatchPartyRuntime();
	}, []);
	const availability = WatchPartyRuntime.availability;
	const unavailable = availability === 'mesh' || availability === 'unsupported';
	const active = WatchPartyRuntime.hasSession;
	let descriptor = WATCH_TOGETHER_DESCRIPTOR;
	if (availability === 'mesh') descriptor = WATCH_PARTY_MESH_DESCRIPTOR;
	else if (availability === 'unsupported') descriptor = WATCH_PARTY_UNSUPPORTED_DESCRIPTOR;
	const label = i18n._(descriptor);
	const handleClick = () => {
		if (unavailable || availability !== 'available') return;
		if (active) {
			if (!WatchPartyRuntime.openCallView()) {
				ToastCommands.createToast({type: 'info', children: i18n._(WATCH_PARTY_OPEN_CALL_VIEW_DESCRIPTOR)});
			}
			return;
		}
		ModalCommands.push(
			modal(() => (
				<WatchPartyStartModal data-flx="tetatet.watch-party.watch-party-button.handle-click.watch-party-start-modal" />
			)),
		);
	};
	return (
		<Tooltip text={label} data-flx="tetatet.watch-party.watch-party-button.tooltip">
			<FocusRing offset={-2} data-flx="tetatet.watch-party.watch-party-button.focus-ring">
				<button
					type="button"
					className={clsx(className, unavailable && styles.buttonUnavailable, active && styles.buttonActive)}
					onClick={handleClick}
					aria-label={label}
					aria-disabled={unavailable || undefined}
					aria-pressed={active}
					data-flx="tetatet.watch-party.watch-party-button.button-unavailable.click"
				>
					<MonitorPlayIcon
						weight={active ? 'fill' : 'bold'}
						className={iconClassName}
						data-flx="tetatet.watch-party.watch-party-button.monitor-play-icon"
					/>
				</button>
			</FocusRing>
		</Tooltip>
	);
});
