// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	createEntranceSoundListenerActions,
	getEntranceSoundListenerView,
} from '@app/features/tetatet/entrance_sound/EntranceSoundListenerControls';
import {
	ENTRANCE_SOUND_FOLLOWS_DEFAULT_DESCRIPTOR,
	ENTRANCE_SOUND_MUTE_DESCRIPTOR,
	ENTRANCE_SOUND_PERSON_VOLUME_DESCRIPTOR,
	ENTRANCE_SOUND_PROFILE_HEADING_DESCRIPTOR,
	ENTRANCE_SOUND_USE_DEFAULT_DESCRIPTOR,
} from '@app/features/tetatet/entrance_sound/EntranceSoundMessages';
import {
	ENTRANCE_SOUND_VOLUME_DEFAULT,
	ENTRANCE_SOUND_VOLUME_MAX,
} from '@app/features/tetatet/entrance_sound/EntranceSoundVolume';
import styles from '@app/features/tetatet/entrance_sound/EntranceSoundVolume.module.css';
import {Button} from '@app/features/ui/button/Button';
import {Slider} from '@app/features/ui/components/Slider';
import {formatRoundedPercentage} from '@app/features/ui/utils/PercentageFormatting';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import type React from 'react';
import {useId, useMemo} from 'react';

interface EntranceSoundProfileControlsProps {
	userId: string;
}

/** Per-person entrance sound volume, mute and "Use default" for the profile popout. */
export const EntranceSoundProfileControls: React.FC<EntranceSoundProfileControlsProps> = observer(({userId}) => {
	const {i18n} = useLingui();
	const muteId = useId();
	const actions = useMemo(() => createEntranceSoundListenerActions(userId), [userId]);
	const view = getEntranceSoundListenerView(userId);
	const volumeLabel = i18n._(ENTRANCE_SOUND_PERSON_VOLUME_DESCRIPTOR);
	const formatPercentage = (value: number) => formatRoundedPercentage(i18n.locale, value);
	return (
		<section
			className={styles.section}
			aria-label={i18n._(ENTRANCE_SOUND_PROFILE_HEADING_DESCRIPTOR)}
			data-flx="tetatet.entrance-sound.profile-controls.section"
		>
			<div className={styles.heading} data-flx="tetatet.entrance-sound.profile-controls.heading">
				{i18n._(ENTRANCE_SOUND_PROFILE_HEADING_DESCRIPTOR)}
			</div>
			<label
				className={styles.checkboxRow}
				htmlFor={muteId}
				data-flx="tetatet.entrance-sound.profile-controls.mute-row"
			>
				<input
					id={muteId}
					type="checkbox"
					checked={view.muted}
					onChange={(event) => actions.setMuted(event.currentTarget.checked)}
					data-flx="tetatet.entrance-sound.profile-controls.mute-checkbox"
				/>
				{i18n._(ENTRANCE_SOUND_MUTE_DESCRIPTOR)}
			</label>
			<div className={styles.field} data-flx="tetatet.entrance-sound.profile-controls.volume-field">
				<div className={styles.labelRow} data-flx="tetatet.entrance-sound.profile-controls.volume-label-row">
					<div className={styles.label} data-flx="tetatet.entrance-sound.profile-controls.volume-label">
						{volumeLabel}
					</div>
					<span className={styles.value} data-flx="tetatet.entrance-sound.profile-controls.volume-value">
						{formatPercentage(view.volume)}
					</span>
				</div>
				<Slider
					value={view.volume}
					defaultValue={view.volume}
					factoryDefaultValue={ENTRANCE_SOUND_VOLUME_DEFAULT}
					minValue={0}
					maxValue={ENTRANCE_SOUND_VOLUME_MAX}
					step={1}
					disabled={view.muted}
					ariaLabel={volumeLabel}
					ariaValueText={formatPercentage(view.volume)}
					onValueRender={formatPercentage}
					onValueChange={actions.setVolume}
					data-flx="tetatet.entrance-sound.profile-controls.volume-slider"
				/>
				<div className={styles.footerRow} data-flx="tetatet.entrance-sound.profile-controls.footer-row">
					<span className={styles.hint} data-flx="tetatet.entrance-sound.profile-controls.default-hint">
						{view.usingDefault
							? i18n._(ENTRANCE_SOUND_FOLLOWS_DEFAULT_DESCRIPTOR, {volume: formatPercentage(view.masterVolume)})
							: null}
					</span>
					<Button
						variant="secondary"
						small
						disabled={view.usingDefault}
						onClick={actions.useDefault}
						data-flx="tetatet.entrance-sound.profile-controls.use-default-button"
					>
						{i18n._(ENTRANCE_SOUND_USE_DEFAULT_DESCRIPTOR)}
					</Button>
				</div>
			</div>
		</section>
	);
});
