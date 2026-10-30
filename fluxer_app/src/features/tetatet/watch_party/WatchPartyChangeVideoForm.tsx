// SPDX-License-Identifier: AGPL-3.0-or-later

import {CANCEL_DESCRIPTOR} from '@app/features/i18n/utils/CommonMessageDescriptors';
import {parseYouTubeLink} from '@app/features/tetatet/watch_party/WatchPartyLink';
import {
	WATCH_PARTY_ADD_HOST_CHANGED_DESCRIPTOR,
	WATCH_PARTY_ADD_TO_QUEUE_DESCRIPTOR,
	WATCH_PARTY_LINK_INVALID_DESCRIPTOR,
	WATCH_PARTY_LINK_LABEL_DESCRIPTOR,
	WATCH_PARTY_NACK_DUPLICATE_DESCRIPTOR,
	WATCH_PARTY_NACK_FULL_DESCRIPTOR,
	WATCH_PARTY_NACK_LIMIT_DESCRIPTOR,
	WATCH_PARTY_NACK_RATE_DESCRIPTOR,
	WATCH_PARTY_PLAY_NOW_DESCRIPTOR,
} from '@app/features/tetatet/watch_party/WatchPartyMessages';
import styles from '@app/features/tetatet/watch_party/WatchPartyPanel.module.css';
import {MAX_QUEUE_ITEMS_PER_SENDER} from '@app/features/tetatet/watch_party/WatchPartyQueue';
import WatchPartyRuntime from '@app/features/tetatet/watch_party/WatchPartyRuntime';
import type {AddStatus} from '@app/features/tetatet/watch_party/WatchPartySession';
import {Button} from '@app/features/ui/button/Button';
import {Form} from '@app/features/ui/components/form/Form';
import {Input} from '@app/features/ui/components/form/FormInput';
import type {I18n} from '@lingui/core';
import {useLingui} from '@lingui/react/macro';
import {observer} from 'mobx-react-lite';
import {useEffect, useState} from 'react';
import {useForm} from 'react-hook-form';

interface FormInputs {
	link: string;
}

function statusText(i18n: I18n, status: AddStatus): string | null {
	switch (status) {
		case 'full':
			return i18n._(WATCH_PARTY_NACK_FULL_DESCRIPTOR);
		case 'duplicate':
			return i18n._(WATCH_PARTY_NACK_DUPLICATE_DESCRIPTOR);
		case 'limit':
			return i18n._(WATCH_PARTY_NACK_LIMIT_DESCRIPTOR, {count: MAX_QUEUE_ITEMS_PER_SENDER});
		case 'rate':
			return i18n._(WATCH_PARTY_NACK_RATE_DESCRIPTOR);
		case 'host-changed':
			return i18n._(WATCH_PARTY_ADD_HOST_CHANGED_DESCRIPTOR);
		default:
			return null;
	}
}

// Inline under the player, so nothing covers it while it plays. The host gets "Play now" and
// "Add to queue"; a follower only "Add to queue", and only while the host has a queue.
export const WatchPartyChangeVideoForm = observer(({onDone, canQueue}: {onDone: () => void; canQueue: boolean}) => {
	const {i18n} = useLingui();
	const isHost = WatchPartyRuntime.view.role === 'host';
	const form = useForm<FormInputs>({defaultValues: {link: ''}});
	const [submitted, setSubmitted] = useState<string | null>(null);
	const link = form.watch('link');
	const parsed = parseYouTubeLink(link ?? '');
	const showError = (link ?? '').trim() !== '' && !parsed;
	const addResult = WatchPartyRuntime.view.full.addResult;
	const result = addResult && addResult.videoId === submitted ? addResult : null;
	const sending = result?.status === 'sent';
	const resultText = result ? statusText(i18n, result.status) : null;

	// The link stays in the field until the item shows up in the queue or the host says no.
	useEffect(() => {
		if (result?.status !== 'added') return;
		WatchPartyRuntime.clearAddResult();
		onDone();
	}, [result?.status, onDone]);

	const addToQueue = () => {
		const value = parseYouTubeLink(form.getValues('link'));
		if (!value) return;
		setSubmitted(value.videoId);
		WatchPartyRuntime.addToQueue(value.videoId, value.startSeconds);
	};
	const onSubmit = (data: FormInputs) => {
		const value = parseYouTubeLink(data.link);
		if (!value) return;
		if (!isHost) {
			addToQueue();
			return;
		}
		WatchPartyRuntime.changeVideo(value.videoId, value.startSeconds);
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
						{...form.register('link', {onChange: () => setSubmitted(null)})}
						autoComplete="off"
						autoFocus={true}
						error={showError ? i18n._(WATCH_PARTY_LINK_INVALID_DESCRIPTOR) : (resultText ?? undefined)}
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
					{canQueue && (
						<Button
							small
							type={isHost ? 'button' : 'submit'}
							variant={isHost ? 'secondary' : 'primary'}
							disabled={!parsed || sending}
							submitting={sending}
							onClick={isHost ? addToQueue : undefined}
							data-flx="tetatet.watch-party.watch-party-change-video-form.button.add-to-queue"
						>
							{i18n._(WATCH_PARTY_ADD_TO_QUEUE_DESCRIPTOR)}
						</Button>
					)}
					{isHost && (
						<Button
							small
							type="submit"
							disabled={!parsed}
							data-flx="tetatet.watch-party.watch-party-change-video-form.button.submit"
						>
							{i18n._(WATCH_PARTY_PLAY_NOW_DESCRIPTOR)}
						</Button>
					)}
				</div>
			</div>
		</Form>
	);
});
