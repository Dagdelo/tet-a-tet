// SPDX-License-Identifier: AGPL-3.0-or-later

import {getActiveInstanceProductName} from '@app/features/app/state/ActiveInstanceProductName';
import styles from '@app/features/tetatet/updater/DesktopUpdatePrompt.module.css';
import {
	LATER_DESCRIPTOR,
	PROMPT_TITLE_DESCRIPTOR,
	PROMPT_VERSION_DESCRIPTOR,
	UPDATE_NOW_DESCRIPTOR,
	WHATS_NEW_DESCRIPTOR,
} from '@app/features/tetatet/updater/DesktopUpdatePromptMessages';
import state from '@app/features/tetatet/updater/DesktopUpdatePromptState';
import {Button, ButtonVariant} from '@app/features/ui/button/Button';
import MobileLayout from '@app/features/ui/state/MobileLayout';
import {isDesktop} from '@app/features/ui/utils/NativeUtils';
import {useLingui} from '@lingui/react/macro';
import {clsx} from 'clsx';
import {observer} from 'mobx-react-lite';
import {useEffect, useId} from 'react';

export const DesktopUpdatePrompt = observer(() => {
	const {i18n} = useLingui();
	const titleId = useId();
	const desktop = isDesktop();
	useEffect(() => {
		if (!desktop) return;
		const refresh = () => state.refreshClock();
		const onVisibilityChange = () => {
			if (document.visibilityState === 'visible') refresh();
		};
		window.addEventListener('focus', refresh);
		document.addEventListener('visibilitychange', onVisibilityChange);
		return () => {
			window.removeEventListener('focus', refresh);
			document.removeEventListener('visibilitychange', onVisibilityChange);
		};
	}, [desktop]);
	if (!desktop) return null;

	const isMobile = MobileLayout.isMobileLayout();
	const visible = state.visible;
	const version = state.availableVersion;
	const title = i18n._(PROMPT_TITLE_DESCRIPTOR, {productName: getActiveInstanceProductName()});
	const versionLine = version == null ? null : i18n._(PROMPT_VERSION_DESCRIPTOR, {version});
	return (
		<>
			<div
				className={styles.visuallyHidden}
				role="status"
				aria-live="polite"
				aria-atomic="true"
				data-flx="tetatet.updater.desktop-update-prompt.announcer"
			>
				{visible ? title : ''}
			</div>
			{visible ? (
				<section
					className={clsx(styles.card, isMobile && styles.cardMobile)}
					aria-labelledby={titleId}
					onKeyDown={(event) => {
						if (event.key === 'Escape') state.later();
					}}
					data-flx="tetatet.updater.desktop-update-prompt.card"
				>
					<p id={titleId} className={styles.title} data-flx="tetatet.updater.desktop-update-prompt.title">
						{title}
					</p>
					{versionLine != null ? (
						<p className={styles.version} data-flx="tetatet.updater.desktop-update-prompt.version">
							{versionLine}
						</p>
					) : null}
					<div className={styles.actions} data-flx="tetatet.updater.desktop-update-prompt.actions">
						<Button
							variant={ButtonVariant.PRIMARY}
							small
							fitContent
							submitting={state.starting}
							onClick={() => void state.updateNow()}
							data-flx="tetatet.updater.desktop-update-prompt.update-now.click"
						>
							{i18n._(UPDATE_NOW_DESCRIPTOR)}
						</Button>
						<Button
							variant={ButtonVariant.SECONDARY}
							small
							fitContent
							onClick={state.later}
							data-flx="tetatet.updater.desktop-update-prompt.later.click"
						>
							{i18n._(LATER_DESCRIPTOR)}
						</Button>
						<Button
							variant={ButtonVariant.GHOST}
							small
							fitContent
							onClick={state.openChangelog}
							data-flx="tetatet.updater.desktop-update-prompt.whats-new.click"
						>
							{i18n._(WHATS_NEW_DESCRIPTOR)}
						</Button>
					</div>
				</section>
			) : null}
		</>
	);
});
