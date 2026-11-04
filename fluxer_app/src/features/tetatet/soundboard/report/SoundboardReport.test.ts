// SPDX-License-Identifier: AGPL-3.0-or-later

import {i18n} from '@lingui/core';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
	fetchTarget: vi.fn(),
	report: vi.fn(),
	openModal: vi.fn(),
	createToast: vi.fn(),
	cacheUsers: vi.fn(),
	getUser: vi.fn(),
	dev: {noOpInAppReports: false},
}));

vi.mock('@app/features/tetatet/soundboard/api/SoundboardApi', () => ({
	fetchSoundboardReportTarget: mocks.fetchTarget,
	reportSoundboardSound: mocks.report,
	toSoundboardError: (error: {status?: number; body?: {code?: string}}) => ({
		code: error?.body?.code ?? null,
		status: error?.status ?? null,
	}),
}));
vi.mock('@app/features/user/state/Users', () => ({default: {cacheUsers: mocks.cacheUsers, getUser: mocks.getUser}}));
vi.mock('@app/features/moderation/utils/ReportActionUtils', () => ({openReportUserProfileModal: mocks.openModal}));
vi.mock('@app/features/ui/commands/ToastCommands', () => ({createToast: mocks.createToast}));
vi.mock('@app/features/devtools/state/DeveloperOptions', () => ({default: mocks.dev}));
vi.mock('@app/features/platform/utils/AppLogger', () => ({
	Logger: class {
		debug = vi.fn();
		info = vi.fn();
		warn = vi.fn();
		error = vi.fn();
	},
}));
vi.mock('@app/features/tetatet/soundboard/SoundboardMessages', () => ({
	SOUNDBOARD_REPORT_NOT_ALLOWED_ERROR_DESCRIPTOR: {id: 'not-allowed', message: 'not allowed'},
	SOUNDBOARD_REPORT_UNAVAILABLE_ERROR_DESCRIPTOR: {id: 'unavailable', message: 'unavailable'},
	SOUNDBOARD_REPORT_OWN_SOUND_ERROR_DESCRIPTOR: {id: 'own', message: 'own'},
	SOUNDBOARD_REPORT_START_ERROR_DESCRIPTOR: {id: 'start', message: 'start'},
}));

import {
	openSoundboardSoundReport,
	submitSoundboardReport,
} from '@app/features/tetatet/soundboard/report/SoundboardReport';
import type {ReportFlowResponse, ReportFlowStep} from '@fluxer/schema/src/domains/report/ReportFlowSchemas';

i18n.loadAndActivate({locale: 'en', messages: {}});

const flow = {revision_hash: 'rev', locale: 'en'} as ReportFlowResponse;
const steps = [{id: 'a'}] as unknown as ReadonlyArray<ReportFlowStep>;
const reportedUser = {id: '55', username: 'bob'};
const user = {id: '55'};

function apiError(status: number, code: string) {
	return {status, body: {code}};
}

describe('SoundboardReport', () => {
	beforeEach(() => {
		for (const m of [mocks.fetchTarget, mocks.report, mocks.openModal, mocks.createToast, mocks.cacheUsers])
			m.mockReset();
		mocks.getUser.mockReset();
		mocks.dev.noOpInAppReports = false;
		mocks.fetchTarget.mockResolvedValue({sound: {id: '7'}, reported_user: reportedUser});
		mocks.getUser.mockReturnValue(user);
		mocks.report.mockResolvedValue({});
	});

	it('caches the uploader and opens the modal with a submit that posts the report', async () => {
		await openSoundboardSoundReport({soundId: '7', channelId: '300'});
		expect(mocks.fetchTarget).toHaveBeenCalledWith('7', '300');
		expect(mocks.cacheUsers).toHaveBeenCalledWith([reportedUser]);
		expect(mocks.getUser).toHaveBeenCalledWith('55');
		const params = mocks.openModal.mock.calls[0][0];
		expect(params.user).toBe(user);
		await params.submit(flow, steps);
		expect(mocks.report).toHaveBeenCalledWith('7', {
			revision_hash: 'rev',
			locale: 'en',
			steps: [...steps],
			channel_id: '300',
		});
	});

	it('sends no channel_id when the opener got none', async () => {
		await openSoundboardSoundReport({soundId: '7'});
		expect(mocks.fetchTarget).toHaveBeenCalledWith('7', undefined);
		await mocks.openModal.mock.calls[0][0].submit(flow, steps);
		expect(mocks.report.mock.calls[0][1]).toEqual({revision_hash: 'rev', locale: 'en', steps: [...steps]});
	});

	it.each([
		['SOUNDBOARD_REPORT_NOT_ALLOWED', 'not allowed'],
		['SOUNDBOARD_UNKNOWN_SOUND', 'unavailable'],
		['UNKNOWN_USER', 'unavailable'],
		['CANNOT_REPORT_YOURSELF', 'own'],
		['SOMETHING_ELSE', 'start'],
	])('shows one toast for %s and opens no modal', async (code, text) => {
		mocks.fetchTarget.mockRejectedValue(apiError(403, code));
		await openSoundboardSoundReport({soundId: '7'});
		expect(mocks.createToast).toHaveBeenCalledTimes(1);
		expect(mocks.createToast.mock.calls[0][0].children).toBe(text);
		expect(mocks.openModal).not.toHaveBeenCalled();
	});

	it('shows the start toast when the user is missing after caching', async () => {
		mocks.getUser.mockReturnValue(undefined);
		await openSoundboardSoundReport({soundId: '7'});
		expect(mocks.createToast.mock.calls[0][0].children).toBe('start');
		expect(mocks.openModal).not.toHaveBeenCalled();
	});

	it('makes no request when in-app reports are no-op', async () => {
		mocks.dev.noOpInAppReports = true;
		await submitSoundboardReport('7', '300', flow, steps);
		expect(mocks.report).not.toHaveBeenCalled();
	});

	it('lets a submit rejection reach the caller with its code', async () => {
		const error = apiError(409, 'ALREADY_REPORTED');
		mocks.report.mockRejectedValue(error);
		await expect(submitSoundboardReport('7', undefined, flow, steps)).rejects.toBe(error);
	});
});
