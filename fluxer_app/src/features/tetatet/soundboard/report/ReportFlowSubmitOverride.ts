// SPDX-License-Identifier: AGPL-3.0-or-later

import type {ReportFlowResponse, ReportFlowStep} from '@fluxer/schema/src/domains/report/ReportFlowSchemas';

export type ReportFlowSubmitOverride = (
	flow: ReportFlowResponse,
	steps: ReadonlyArray<ReportFlowStep>,
) => Promise<void>;

export function selectReportFlowSubmit(
	context: {type: string; submit?: ReportFlowSubmitOverride},
	fallback: ReportFlowSubmitOverride,
): ReportFlowSubmitOverride {
	if (context.type === 'user' && context.submit) return context.submit;
	return fallback;
}
