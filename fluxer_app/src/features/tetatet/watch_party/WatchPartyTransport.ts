// SPDX-License-Identifier: AGPL-3.0-or-later

import {Logger} from '@app/features/platform/utils/AppLogger';
import {WATCH_PARTY_TOPIC} from '@app/features/tetatet/watch_party/WatchPartyProtocol';
import {ConnectionState, type Participant, type RemoteParticipant, type Room, RoomEvent} from 'livekit-client';

const logger = new Logger('WatchPartyTransport');

export interface WatchPartyTransportHandlers {
	onConnected: () => void;
	onReconnected: () => void;
	onDisconnected: () => void;
	onData: (sender: string, payload: Uint8Array) => void;
	onParticipantJoined: (identity: string) => void;
	onParticipantLeft: (identity: string) => void;
	onActiveSpeakers: (identities: Array<string>) => void;
}

// Data in and out of one LiveKit room, on the watch party topic only.
export class WatchPartyTransport {
	private disposer: (() => void) | null = null;

	constructor(
		readonly room: Room,
		private readonly handlers: WatchPartyTransportHandlers,
	) {}

	get connected(): boolean {
		return this.room.state === ConnectionState.Connected;
	}

	get localIdentity(): string {
		return this.room.localParticipant.identity;
	}

	get remoteIdentities(): Array<string> {
		return [...this.room.remoteParticipants.keys()];
	}

	bind(): void {
		if (this.disposer) return;
		const {room, handlers} = this;
		const onData = (payload: Uint8Array, participant?: Participant, _kind?: unknown, topic?: string) => {
			if (topic !== WATCH_PARTY_TOPIC || !participant) return;
			handlers.onData(participant.identity, payload);
		};
		const onJoined = (participant: RemoteParticipant) => handlers.onParticipantJoined(participant.identity);
		const onLeft = (participant: RemoteParticipant) => handlers.onParticipantLeft(participant.identity);
		const onSpeakers = (speakers: Array<Participant>) => handlers.onActiveSpeakers(speakers.map((p) => p.identity));
		const onConnected = () => handlers.onConnected();
		const onReconnected = () => handlers.onReconnected();
		const onDisconnected = () => handlers.onDisconnected();
		room.on(RoomEvent.DataReceived, onData);
		room.on(RoomEvent.ParticipantConnected, onJoined);
		room.on(RoomEvent.ParticipantDisconnected, onLeft);
		room.on(RoomEvent.ActiveSpeakersChanged, onSpeakers);
		room.on(RoomEvent.Connected, onConnected);
		room.on(RoomEvent.Reconnected, onReconnected);
		room.on(RoomEvent.Disconnected, onDisconnected);
		this.disposer = () => {
			room.off(RoomEvent.DataReceived, onData);
			room.off(RoomEvent.ParticipantConnected, onJoined);
			room.off(RoomEvent.ParticipantDisconnected, onLeft);
			room.off(RoomEvent.ActiveSpeakersChanged, onSpeakers);
			room.off(RoomEvent.Connected, onConnected);
			room.off(RoomEvent.Reconnected, onReconnected);
			room.off(RoomEvent.Disconnected, onDisconnected);
		};
		if (this.connected) handlers.onConnected();
	}

	dispose(): void {
		this.disposer?.();
		this.disposer = null;
	}

	send(payload: Uint8Array<ArrayBuffer>, to?: string): void {
		if (!this.disposer || !this.connected) return;
		this.room.localParticipant
			.publishData(payload, {
				reliable: true,
				topic: WATCH_PARTY_TOPIC,
				...(to ? {destinationIdentities: [to]} : {}),
			})
			.catch((error: unknown) => logger.debug('Watch party send failed', error));
	}
}
