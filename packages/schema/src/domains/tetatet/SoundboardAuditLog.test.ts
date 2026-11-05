// SPDX-License-Identifier: AGPL-3.0-or-later

import {AuditLogActionType} from '@fluxer/constants/src/AuditLogActionType';
import {GuildAuditLogListQuery} from '@fluxer/schema/src/domains/guild/GuildAuditLogSchemas';
import {
	AuditLogActionTypeFilterSchema,
	AuditLogActionTypeSchema,
} from '@fluxer/schema/src/primitives/AuditLogValidators';
import {describe, expect, it} from 'vitest';
import {
	TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPE_PAIRS,
	TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPES,
} from './SoundboardAuditLog';

describe('soundboard audit actions', () => {
	it('registers all eight values with their enum names', () => {
		expect(TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPE_PAIRS.map(([value]) => value)).toEqual([
			230, 231, 232, 233, 234, 235, 236, 237,
		]);
		for (const [value, name] of TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPE_PAIRS) {
			expect(AuditLogActionType[value]).toBe(name);
		}
		expect(TETATET_SOUNDBOARD_AUDIT_LOG_ACTION_TYPES).toEqual([230, 231, 232, 233, 234, 235, 236, 237]);
	});

	it('accepts soundboard actions in responses and filters', () => {
		expect(AuditLogActionTypeSchema.parse(230)).toBe(230);
		expect(AuditLogActionTypeFilterSchema.parse(233)).toBe(233);
		for (const schema of [AuditLogActionTypeSchema, AuditLogActionTypeFilterSchema]) {
			for (const value of [230, 231, 232, 233, 234, 235, 236, 237]) expect(schema.parse(value)).toBe(value);
			for (const value of [229, 238]) expect(() => schema.parse(value)).toThrow();
		}
		expect(GuildAuditLogListQuery.parse({action_type: '232'}).action_type).toBe(232);
	});
});
