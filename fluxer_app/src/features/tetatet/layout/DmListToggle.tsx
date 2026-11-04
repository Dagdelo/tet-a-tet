// SPDX-License-Identifier: AGPL-3.0-or-later

import Keybind from '@app/features/input/state/InputKeybind';
import {isApplePlatform} from '@app/features/platform/utils/PlatformHelpers';
import {comboListToAriaKeyShortcuts} from '@app/features/tetatet/layout/AriaKeyShortcuts';
import styles from '@app/features/tetatet/layout/DirectMessageStrip.module.css';
import SidebarCollapse from '@app/features/tetatet/layout/SidebarCollapse';
import {COLLAPSE_LIST_LABEL, EXPAND_LIST_LABEL} from '@app/features/tetatet/layout/SidebarCollapseMessages';
import {TooltipWithKeybind} from '@app/features/ui/keybind_hint/KeybindHint';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {Tooltip} from '@app/features/ui/tooltip/Tooltip';
import {useLingui} from '@lingui/react/macro';
import {SidebarSimpleIcon} from '@phosphor-icons/react';
import {observer} from 'mobx-react-lite';
import {useEffect, useRef} from 'react';

interface DmListToggleProps {
	/** True for the collapse button in the full list, false for the expand button at the top of the strip. */
	expanded: boolean;
}

/** The one toggle for both states. It takes focus when it replaces a toggle that had focus, and it hides on mobile. */
export const DmListToggle = observer(function DmListToggle({expanded}: DmListToggleProps) {
	const {i18n} = useLingui();
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		if (SidebarCollapse.consumeFocusRestore()) buttonRef.current?.focus();
	}, []);
	if (MobileLayout.enabled) return null;
	const label = i18n._(expanded ? COLLAPSE_LIST_LABEL : EXPAND_LIST_LABEL);
	const shortcuts = comboListToAriaKeyShortcuts(
		Keybind.getActiveCombosForAction('nav_toggle_dm_list'),
		isApplePlatform(),
	);
	return (
		<Tooltip
			text={() => (
				<TooltipWithKeybind
					label={label}
					action="nav_toggle_dm_list"
					data-flx="tetatet.layout.dm-list-toggle.tooltip-with-keybind"
				/>
			)}
			position={expanded ? 'top' : 'right'}
			data-flx="tetatet.layout.dm-list-toggle.tooltip"
		>
			<button
				ref={buttonRef}
				type="button"
				className={expanded ? styles.collapseButton : styles.stripButton}
				aria-label={label}
				aria-expanded={expanded}
				aria-keyshortcuts={shortcuts}
				onClick={SidebarCollapse.toggle}
				data-flx="tetatet.layout.dm-list-toggle.toggle.button"
			>
				<SidebarSimpleIcon
					size={expanded ? 16 : 18}
					aria-hidden="true"
					data-flx="tetatet.layout.dm-list-toggle.sidebar-simple-icon"
				/>
			</button>
		</Tooltip>
	);
});
