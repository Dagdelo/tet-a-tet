// SPDX-License-Identifier: AGPL-3.0-or-later

import {LimitResolver} from '@app/features/app/utils/LimitResolverAdapter';
import {isLimitToggleEnabled} from '@app/features/app/utils/LimitUtils';
import {SOUNDBOARD_FEATURE_FLAG} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

export function isSoundboardEnabled(): boolean {
	return isLimitToggleEnabled(
		{[SOUNDBOARD_FEATURE_FLAG]: LimitResolver.resolve({key: SOUNDBOARD_FEATURE_FLAG, fallback: 0})},
		SOUNDBOARD_FEATURE_FLAG,
	);
}
