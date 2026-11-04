// SPDX-License-Identifier: AGPL-3.0-or-later
import {createReportID} from '@app/api/BrandedTypes';
import {getReportFlowResponse} from '@app/api/report/flows/ReportFlowRegistry';
import {ReportRepository} from '@app/api/report/ReportRepository';
import type {ReportFlowStep} from '@fluxer/schema/src/domains/report/ReportFlowSchemas';
import type {SoundboardReportRequest} from '@fluxer/schema/src/domains/tetatet/SoundboardSchemas';

export const USER_REPORT_WALK: ReadonlyArray<ReportFlowStep> = [
	{screen_id: 'profile_intro'},
	{screen_id: 'profile_parts', item_ids: ['name']},
	{screen_id: 'root_user', option_id: 'spam'},
	{screen_id: 'spam_profile', option_id: 'spam_profile'},
];
export const currentUserFlowHash = () => getReportFlowResponse('user', 'in_app', 'en-US').revision_hash;
export const reportSoundBody = (overrides: Partial<SoundboardReportRequest> = {}): SoundboardReportRequest => ({
	revision_hash: currentUserFlowHash(),
	steps: [...USER_REPORT_WALK],
	...overrides,
});
export const readStoredReport = (reportId: string) =>
	new ReportRepository().getReport(createReportID(BigInt(reportId)));
