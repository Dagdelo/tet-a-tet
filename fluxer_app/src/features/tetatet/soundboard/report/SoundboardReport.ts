// SPDX-License-Identifier: AGPL-3.0-or-later

import DeveloperOptions from '@app/features/devtools/state/DeveloperOptions';
import {openReportUserProfileModal} from '@app/features/moderation/utils/ReportActionUtils';
import {Logger} from '@app/features/platform/utils/AppLogger';
import {
	fetchSoundboardReportTarget,
	reportSoundboardSound,
	toSoundboardError,
} from '@app/features/tetatet/soundboard/api/SoundboardApi';
import {
	SOUNDBOARD_REPORT_NOT_ALLOWED_ERROR_DESCRIPTOR,
	SOUNDBOARD_REPORT_OWN_SOUND_ERROR_DESCRIPTOR,
	SOUNDBOARD_REPORT_START_ERROR_DESCRIPTOR,
	SOUNDBOARD_REPORT_UNAVAILABLE_ERROR_DESCRIPTOR,
} from '@app/features/tetatet/soundboard/SoundboardMessages';
import * as ToastCommands from '@app/features/ui/commands/ToastCommands';
import Users from '@app/features/user/state/Users';
import {APIErrorCodes} from '@fluxer/constants/src/ApiErrorCodes';
import type {ReportFlowResponse, ReportFlowStep} from '@fluxer/schema/src/domains/report/ReportFlowSchemas';
import {SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import type {MessageDescriptor} from '@lingui/core';
import {i18n} from '@lingui/core';

const logger = new Logger('SoundboardReport');

function startFailureDescriptor(code: string | null): MessageDescriptor {
	switch (code) {
		case SoundboardErrorCodes.REPORT_NOT_ALLOWED:
			return SOUNDBOARD_REPORT_NOT_ALLOWED_ERROR_DESCRIPTOR;
		case SoundboardErrorCodes.UNKNOWN_SOUND:
		case APIErrorCodes.UNKNOWN_USER:
			return SOUNDBOARD_REPORT_UNAVAILABLE_ERROR_DESCRIPTOR;
		case APIErrorCodes.CANNOT_REPORT_YOURSELF:
			return SOUNDBOARD_REPORT_OWN_SOUND_ERROR_DESCRIPTOR;
		default:
			return SOUNDBOARD_REPORT_START_ERROR_DESCRIPTOR;
	}
}

function showError(descriptor: MessageDescriptor): void {
	ToastCommands.createToast({type: 'error', children: i18n._(descriptor)});
}

export async function submitSoundboardReport(
	soundId: string,
	channelId: string | undefined,
	flow: ReportFlowResponse,
	steps: ReadonlyArray<ReportFlowStep>,
): Promise<void> {
	if (DeveloperOptions.noOpInAppReports) {
		logger.info('No-op in-app reports is enabled; skipping network call.');
		return;
	}
	try {
		await reportSoundboardSound(soundId, {
			revision_hash: flow.revision_hash,
			locale: flow.locale,
			steps: [...steps],
			...(channelId ? {channel_id: channelId} : {}),
		});
	} catch (error) {
		const {status, code} = toSoundboardError(error);
		logger.error('Failed to submit soundboard report', {sound_id: soundId, status, code});
		throw error;
	}
}

export async function openSoundboardSoundReport(input: {soundId: string; channelId?: string}): Promise<void> {
	const {soundId, channelId} = input;
	let target: Awaited<ReturnType<typeof fetchSoundboardReportTarget>>;
	try {
		target = await fetchSoundboardReportTarget(soundId, channelId);
	} catch (error) {
		const {status, code} = toSoundboardError(error);
		logger.warn('Soundboard report target failed', {sound_id: soundId, status, code});
		showError(startFailureDescriptor(code));
		return;
	}
	Users.cacheUsers([target.reported_user]);
	const user = Users.getUser(target.reported_user.id);
	if (!user) {
		showError(SOUNDBOARD_REPORT_START_ERROR_DESCRIPTOR);
		return;
	}
	openReportUserProfileModal({
		user,
		submit: (flow, steps) => submitSoundboardReport(soundId, channelId, flow, steps),
	});
}
