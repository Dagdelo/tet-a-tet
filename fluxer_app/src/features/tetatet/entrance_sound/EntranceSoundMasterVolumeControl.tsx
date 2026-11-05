// SPDX-License-Identifier: AGPL-3.0-or-later

import EntranceSoundMasterVolume from '@app/features/tetatet/entrance_sound/EntranceSoundMasterVolume';
import {
	ENTRANCE_SOUNDS_VOLUME_DESCRIPTOR,
	ENTRANCE_SOUNDS_VOLUME_HINT_DESCRIPTOR,
} from '@app/features/tetatet/entrance_sound/EntranceSoundMessages';
import {
	ENTRANCE_SOUND_VOLUME_DEFAULT,
	ENTRANCE_SOUND_VOLUME_MAX,
} from '@app/features/tetatet/entrance_sound/EntranceSoundVolume';
import styles from '@app/features/tetatet/entrance_sound/EntranceSoundVolume.module.css';
import {RESET_SLIDER_TO_DEFAULT_VALUE_DESCRIPTOR, Slider} from '@app/features/ui/components/Slider';
import {canResetSliderValue, SliderResetIconButton} from '@app/features/ui/components/slider/SliderResetIconButton';
import {formatRoundedPercentage} from '@app/features/ui/utils/PercentageFormatting';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import type React from 'react';

/** Voice settings slider for the volume of every entrance sound. Sits next to the input and output volumes. */
export const EntranceSoundMasterVolumeControl: React.FC = observer(() => {
	const {i18n} = useLingui();
	const volume = EntranceSoundMasterVolume.getVolume();
	const label = i18n._(ENTRANCE_SOUNDS_VOLUME_DESCRIPTOR);
	const formatPercentage = (value: number) => formatRoundedPercentage(i18n.locale, value);
	return (
		<div className={styles.field} data-flx="tetatet.entrance-sound.master-volume.field">
			<div className={styles.labelRow} data-flx="tetatet.entrance-sound.master-volume.label-row">
				<div className={styles.label} data-flx="tetatet.entrance-sound.master-volume.label">
					{label}
				</div>
				<SliderResetIconButton
					canReset={canResetSliderValue(volume, ENTRANCE_SOUND_VOLUME_DEFAULT)}
					onReset={() => EntranceSoundMasterVolume.reset()}
					ariaLabel={i18n._(RESET_SLIDER_TO_DEFAULT_VALUE_DESCRIPTOR)}
					dataFlx="tetatet.entrance-sound.master-volume.reset-button"
					data-flx="tetatet.entrance-sound.master-volume.slider-reset-icon-button"
				/>
			</div>
			<Slider
				value={volume}
				defaultValue={volume}
				factoryDefaultValue={ENTRANCE_SOUND_VOLUME_DEFAULT}
				minValue={0}
				maxValue={ENTRANCE_SOUND_VOLUME_MAX}
				step={1}
				markers={[0, 50, 100, 150, 200]}
				stickToMarkers={false}
				ariaLabel={label}
				ariaValueText={formatPercentage(volume)}
				onMarkerRender={formatPercentage}
				onValueRender={formatPercentage}
				onValueChange={(value) => EntranceSoundMasterVolume.setVolume(value)}
				data-flx="tetatet.entrance-sound.master-volume.slider"
			/>
			<p className={styles.hint} data-flx="tetatet.entrance-sound.master-volume.hint">
				{i18n._(ENTRANCE_SOUNDS_VOLUME_HINT_DESCRIPTOR)}
			</p>
		</div>
	);
});
