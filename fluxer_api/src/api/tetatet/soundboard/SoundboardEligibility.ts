// SPDX-License-Identifier: AGPL-3.0-or-later
import type {GatewayVoiceStateEntry} from '@app/api/infrastructure/IGatewayService';

export function evaluateDmRoster({
	entries,
	senderId,
	connectionId,
	blockingSenderIds,
}: {
	entries: Array<GatewayVoiceStateEntry>;
	senderId: string;
	connectionId: string;
	blockingSenderIds: Set<string>;
}): {sender: 'ok' | 'not_in_call' | 'deafened'; recipients: Array<string>} {
	const sender = entries.find((entry) => entry.userId === senderId && entry.connectionId === connectionId);
	if (!sender) return {sender: 'not_in_call', recipients: []};
	if (sender.selfDeaf || sender.deaf) return {sender: 'deafened', recipients: []};
	return {sender: 'ok', recipients: recipientsForRoster(entries, senderId, blockingSenderIds)};
}

export type GuildSenderVerdict = 'ok' | 'not_in_call' | 'deafened' | 'muted' | 'suppressed';

function recipientsForRoster(
	entries: Array<GatewayVoiceStateEntry>,
	senderId: string,
	blockingSenderIds: Set<string>,
): Array<string> {
	const recipients = new Set(
		entries
			.filter((entry) => !entry.selfDeaf && !entry.deaf && !blockingSenderIds.has(entry.userId))
			.map((entry) => entry.userId),
	);
	recipients.add(senderId);
	return [...recipients];
}
export function evaluateGuildRoster({
	entries,
	senderId,
	connectionId,
	blockingSenderIds,
}: {
	entries: Array<GatewayVoiceStateEntry>;
	senderId: string;
	connectionId: string;
	blockingSenderIds: Set<string>;
}): {sender: GuildSenderVerdict; recipients: Array<string>} {
	const sender = entries.find((entry) => entry.userId === senderId && entry.connectionId === connectionId);
	if (!sender) return {sender: 'not_in_call', recipients: []};
	if (sender.selfDeaf || sender.deaf) return {sender: 'deafened', recipients: []};
	if (sender.mute) return {sender: 'muted', recipients: recipientsForRoster(entries, senderId, blockingSenderIds)};
	if (sender.suppress)
		return {sender: 'suppressed', recipients: recipientsForRoster(entries, senderId, blockingSenderIds)};
	return {sender: 'ok', recipients: recipientsForRoster(entries, senderId, blockingSenderIds)};
}
