// SPDX-License-Identifier: AGPL-3.0-or-later

import * as Modal from '@app/features/app/components/dialogs/Modal';
import {CANCEL_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {WatchPartyConsent} from '@app/features/tetatet/watch_party/WatchPartyConsent';
import {parseYouTubeLink} from '@app/features/tetatet/watch_party/WatchPartyLink';
import {
	WATCH_PARTY_LINK_INVALID_DESCRIPTOR,
	WATCH_PARTY_LINK_LABEL_DESCRIPTOR,
	WATCH_PARTY_START_DESCRIPTOR,
	WATCH_TOGETHER_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import WatchPartyPrefs from '@app/features/tetatet/watch_party/WatchPartyPrefs';
import WatchPartyRuntime from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import {Button} from '@app/features/ui/button/Button';
import * as ModalCommands from '@app/features/ui/commands/ModalCommands';
import {modal} from '@app/features/ui/commands/ModalCommands';
import {Form} from '@app/features/ui/components/form/Form';
import {Input} from '@app/features/ui/components/form/FormInput';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useForm} from 'react-hook-form';

interface FormInputs {
	link: string;
}

export const WatchPartyStartModal = observer(() => {
	const {i18n} = useLingui();
	const form = useForm<FormInputs>({defaultValues: {link: ''}});
	const link = form.watch('link');
	const parsed = parseYouTubeLink(link ?? '');
	const showError = (link ?? '').trim() !== '' && !parsed;
	const title = i18n._(WATCH_TOGETHER_DESCRIPTOR);
	const submitLabel = i18n._(WATCH_PARTY_START_DESCRIPTOR);
	const onSubmit = (data: FormInputs) => {
		const result = parseYouTubeLink(data.link);
		if (!result) return;
		WatchPartyRuntime.start(result.videoId, result.startSeconds);
		ModalCommands.pop();
		WatchPartyRuntime.openCallView();
	};
	const consented = WatchPartyPrefs.youtubeConsent;
	return (
		<Modal.Root size="small" centered data-flx="tetatet.watch-party.watch-party-start-modal.modal-root">
			<Form form={form} onSubmit={onSubmit} data-flx="tetatet.watch-party.watch-party-start-modal.form.submit">
				<Modal.Header title={title} data-flx="tetatet.watch-party.watch-party-start-modal.modal-header" />
				<Modal.Content data-flx="tetatet.watch-party.watch-party-start-modal.modal-content">
					<Modal.ContentLayout data-flx="tetatet.watch-party.watch-party-start-modal.modal-content-layout">
						{consented ? (
							<Input
								data-flx="tetatet.watch-party.watch-party-start-modal.input"
								{...form.register('link')}
								autoComplete="off"
								autoFocus={true}
								error={showError ? i18n._(WATCH_PARTY_LINK_INVALID_DESCRIPTOR) : undefined}
								label={i18n._(WATCH_PARTY_LINK_LABEL_DESCRIPTOR)}
								maxLength={2048}
								placeholder="https://www.youtube.com/watch?v=..."
								required={true}
							/>
						) : (
							<WatchPartyConsent data-flx="tetatet.watch-party.watch-party-start-modal.watch-party-consent" />
						)}
					</Modal.ContentLayout>
				</Modal.Content>
				<Modal.Footer data-flx="tetatet.watch-party.watch-party-start-modal.modal-footer">
					<Button
						onClick={ModalCommands.pop}
						variant="secondary"
						data-flx="tetatet.watch-party.watch-party-start-modal.button.pop"
					>
						{i18n._(CANCEL_DESCRIPTOR)}
					</Button>
					<Button
						type="submit"
						disabled={!consented || !parsed}
						data-flx="tetatet.watch-party.watch-party-start-modal.button.submit"
					>
						{submitLabel}
					</Button>
				</Modal.Footer>
			</Form>
		</Modal.Root>
	);
});

export function openWatchPartyStartModal(): void {
	ModalCommands.push(
		modal(() => (
			<WatchPartyStartModal data-flx="tetatet.watch-party.watch-party-button.handle-click.watch-party-start-modal" />
		)),
	);
}
