// SPDX-License-Identifier: AGPL-3.0-or-later

import {getCachedNumberFormat} from '@app/features/i18n/utils/IntlCache';
import {
	ENTRANCE_SOUND_GAIN_MAX_DB,
	ENTRANCE_SOUND_GAIN_MIN_DB,
	ENTRANCE_SOUND_GAIN_STEP_DB,
} from '@app/features/tetatet/entrance_sound/EntranceSoundGain';
import {
	ENTRANCE_SOUND_GAIN_ARIA_DESCRIPTOR,
	ENTRANCE_SOUND_GAIN_DESCRIPTOR,
	ENTRANCE_SOUND_GAIN_HINT_DESCRIPTOR,
} from '@app/features/tetatet/entrance_sound/EntranceSoundMessages';
import styles from '@app/features/tetatet/entrance_sound/EntranceSoundVolume.module.css';
import {Slider} from '@app/features/ui/components/Slider';
import {useLingui} from '@lingui/react/macro';
import type React from 'react';

interface EntranceSoundGainControlProps {
	gainDb: number;
	onChange: (gainDb: number) => void;
}

/** Gain slider of the entrance sound trimmer. */
export const EntranceSoundGainControl: React.FC<EntranceSoundGainControlProps> = ({gainDb, onChange}) => {
	const {i18n} = useLingui();
	const formatDb = (value: number) =>
		`${getCachedNumberFormat(i18n.locale, {
			signDisplay: 'exceptZero',
			minimumFractionDigits: 1,
			maximumFractionDigits: 1,
		}).format(value)} dB`;
	return (
		<div className={styles.field} data-flx="tetatet.entrance-sound.gain.field">
			<div className={styles.labelRow} data-flx="tetatet.entrance-sound.gain.label-row">
				<div className={styles.label} data-flx="tetatet.entrance-sound.gain.label">
					{i18n._(ENTRANCE_SOUND_GAIN_DESCRIPTOR)}
				</div>
				<span className={styles.value} data-flx="tetatet.entrance-sound.gain.value">
					{formatDb(gainDb)}
				</span>
			</div>
			<Slider
				value={gainDb}
				defaultValue={gainDb}
				factoryDefaultValue={0}
				minValue={ENTRANCE_SOUND_GAIN_MIN_DB}
				maxValue={ENTRANCE_SOUND_GAIN_MAX_DB}
				step={ENTRANCE_SOUND_GAIN_STEP_DB}
				ariaLabel={i18n._(ENTRANCE_SOUND_GAIN_ARIA_DESCRIPTOR)}
				ariaValueText={formatDb(gainDb)}
				onValueRender={formatDb}
				onValueChange={onChange}
				data-flx="tetatet.entrance-sound.gain.slider"
			/>
			<p className={styles.hint} data-flx="tetatet.entrance-sound.gain.hint">
				{i18n._(ENTRANCE_SOUND_GAIN_HINT_DESCRIPTOR)}
			</p>
		</div>
	);
};
