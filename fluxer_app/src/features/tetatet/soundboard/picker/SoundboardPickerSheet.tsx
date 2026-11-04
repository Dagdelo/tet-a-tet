// SPDX-License-Identifier: AGPL-3.0-or-later

import {SoundboardPicker} from '@app/features/tetatet/soundboard/picker/SoundboardPicker';
import {isSoundboardSheetOpen, setSoundboardSheetOpen} from '@app/features/tetatet/soundboard/picker/SoundboardToggle';
import {SOUNDBOARD_TITLE_DESCRIPTOR} from '@app/features/tetatet/soundboard/SoundboardMessages';
import {BottomSheet} from '@app/features/ui/bottom_sheet/BottomSheet';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';

export const SoundboardPickerSheet = observer(() => {
	const {i18n} = useLingui();
	const isOpen = isSoundboardSheetOpen();
	return (
		<BottomSheet
			isOpen={isOpen}
			onClose={() => setSoundboardSheetOpen(false)}
			title={i18n._(SOUNDBOARD_TITLE_DESCRIPTOR)}
			snapPoints={[0, 0.6, 1]}
			initialSnap={1}
			data-flx="tetatet.soundboard.picker.sheet.bottom-sheet"
		>
			{isOpen ? <SoundboardPicker data-flx="tetatet.soundboard.picker.sheet.picker" /> : null}
		</BottomSheet>
	);
});

SoundboardPickerSheet.displayName = 'SoundboardPickerSheet';
