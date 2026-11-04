// SPDX-License-Identifier: AGPL-3.0-or-later

import {
	type ReportFlowSubmitOverride,
	selectReportFlowSubmit,
} from '@app/features/tetatet/soundboard/report/ReportFlowSubmitOverride';
import type {ReportFlowResponse, ReportFlowStep} from '@fluxer/schema/src/domains/report/ReportFlowSchemas';
import {describe, expect, it, vi} from 'vitest';

const flow = {revision_hash: 'h', locale: 'en'} as ReportFlowResponse;
const steps = [] as ReadonlyArray<ReportFlowStep>;

describe('selectReportFlowSubmit', () => {
	it('returns the override for a user context that has one', async () => {
		const submit = vi.fn<ReportFlowSubmitOverride>(async () => {});
		const fallback = vi.fn<ReportFlowSubmitOverride>(async () => {});
		await selectReportFlowSubmit({type: 'user', submit}, fallback)(flow, steps);
		expect(submit).toHaveBeenCalledWith(flow, steps);
		expect(fallback).not.toHaveBeenCalled();
	});

	it.each([['user'], ['message']])('returns the fallback for a %s context without an override', async (type) => {
		const fallback = vi.fn<ReportFlowSubmitOverride>(async () => {});
		await selectReportFlowSubmit({type}, fallback)(flow, steps);
		expect(fallback).toHaveBeenCalledWith(flow, steps);
	});

	it('ignores an override on a message context', async () => {
		const submit = vi.fn<ReportFlowSubmitOverride>(async () => {});
		const fallback = vi.fn<ReportFlowSubmitOverride>(async () => {});
		await selectReportFlowSubmit({type: 'message', submit}, fallback)(flow, steps);
		expect(submit).not.toHaveBeenCalled();
		expect(fallback).toHaveBeenCalledTimes(1);
	});
});
