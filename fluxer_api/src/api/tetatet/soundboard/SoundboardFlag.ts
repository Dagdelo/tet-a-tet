// SPDX-License-Identifier: AGPL-3.0-or-later
import {resolveLimitSafe} from '@app/api/limits/LimitConfigUtils';
import {createLimitMatchContext} from '@app/api/limits/LimitMatchContextBuilder';
import {getLimitConfigService} from '@app/api/middleware/ServiceSingletons';
import type {User} from '@app/api/models/User';
import type {HonoEnv} from '@app/api/types/HonoEnv';
import {SOUNDBOARD_FEATURE_FLAG, SoundboardErrorCodes} from '@fluxer/schema/src/domains/tetatet/SoundboardConstants';
import {createMiddleware} from 'hono/factory';
import {SoundboardError} from './SoundboardErrors';
export function isSoundboardEnabled(user: User): boolean {
	return (
		resolveLimitSafe(
			getLimitConfigService().getConfigSnapshot(),
			createLimitMatchContext({user}),
			SOUNDBOARD_FEATURE_FLAG,
			0,
		) === 1
	);
}
export function assertSoundboardEnabled(user: User): void {
	if (!isSoundboardEnabled(user)) throw new SoundboardError(SoundboardErrorCodes.DISABLED, 404);
}
export const SoundboardEnabled = createMiddleware<HonoEnv>(async (ctx, next) => {
	assertSoundboardEnabled(ctx.get('user'));
	await next();
});
