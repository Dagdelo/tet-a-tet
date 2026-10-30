// SPDX-License-Identifier: AGPL-3.0-or-later

import {CANCEL_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {parseYouTubeLink} from '@app/features/tetatet/watch_party/WatchPartyLink';
import {
	WATCH_PARTY_CHANGE_DESCRIPTOR,
	WATCH_PARTY_LINK_INVALID_DESCRIPTOR,
	WATCH_PARTY_LINK_LABEL_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import WatchPartyRuntime from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {Button} from '@app/features/ui/button/Button';
import {Form} from '@app/features/ui/components/form/Form';
import {Input} from '@app/features/ui/components/form/FormInput';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useForm} from 'react-hook-form';

interface FormInputs {
	link: string;
}

// Inline under the player, so nothing covers it while it plays.
export const WatchPartyChangeVideoForm = observer(({onDone}: {onDone: () => void}) => {
	const {i18n} = useLingui();
	const form = useForm<FormInputs>({defaultValues: {link: ''}});
	const link = form.watch('link');
	const parsed = parseYouTubeLink(link ?? '');
	const showError = (link ?? '').trim() !== '' && !parsed;
	const onSubmit = (data: FormInputs) => {
		const result = parseYouTubeLink(data.link);
		if (!result) return;
		WatchPartyRuntime.changeVideo(result.videoId, result.startSeconds);
		onDone();
	};
	return (
		<Form form={form} onSubmit={onSubmit} data-flx="tetatet.watch-party.watch-party-change-video-form.form.submit">
			<div className={styles.changeVideo} data-flx="tetatet.watch-party.watch-party-change-video-form.change-video">
				<div
					className={styles.changeVideoInput}
					data-flx="tetatet.watch-party.watch-party-change-video-form.change-video-input"
				>
					<Input
						data-flx="tetatet.watch-party.watch-party-change-video-form.input"
						{...form.register('link')}
						autoComplete="off"
						autoFocus={true}
						error={showError ? i18n._(WATCH_PARTY_LINK_INVALID_DESCRIPTOR) : undefined}
						label={i18n._(WATCH_PARTY_LINK_LABEL_DESCRIPTOR)}
						maxLength={2048}
						placeholder="https://www.youtube.com/watch?v=..."
						required={true}
					/>
				</div>
				<div className={styles.actions} data-flx="tetatet.watch-party.watch-party-change-video-form.actions">
					<Button
						small
						variant="secondary"
						onClick={onDone}
						data-flx="tetatet.watch-party.watch-party-change-video-form.button.done"
					>
						{i18n._(CANCEL_DESCRIPTOR)}
					</Button>
					<Button
						small
						type="submit"
						disabled={!parsed}
						data-flx="tetatet.watch-party.watch-party-change-video-form.button.submit"
					>
						{i18n._(WATCH_PARTY_CHANGE_DESCRIPTOR)}
					</Button>
				</div>
			</div>
		</Form>
	);
});
