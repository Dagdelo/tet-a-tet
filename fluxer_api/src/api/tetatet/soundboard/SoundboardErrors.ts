// SPDX-License-Identifier: AGPL-3.0-or-later

import {FluxerError, type FluxerErrorData, type FluxerErrorStatus} from '@fluxer/errors/src/FluxerError';
import type {SoundboardErrorCode} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';

export class SoundboardError extends FluxerError {
	constructor(code: SoundboardErrorCode, status: FluxerErrorStatus, data?: FluxerErrorData, message?: string) {
		super({code, status, data, message});
	}
}
