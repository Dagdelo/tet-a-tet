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
	const recipients = new Set(
		entries
			.filter((entry) => !entry.selfDeaf && !entry.deaf && !blockingSenderIds.has(entry.userId))
			.map((entry) => entry.userId),
	);
	recipients.add(senderId);
	return {sender: 'ok', recipients: [...recipients]};
}
