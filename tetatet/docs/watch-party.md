# YouTube watch party

Design for issue #197. People in a voice call paste a YouTube link and watch it together. Each person runs their own YouTube player. One person, the host, is the clock, and the others follow it over LiveKit data messages in the voice room. There is no server state, no YouTube API key and no search.

This document covers the MVP. The Full phase adds a queue, asking for control, a buffering hold, a captions toggle and autoplay of the next item. None of that is designed here, but the protocol leaves room for it (see "Versioning").

Line numbers are from `tet-a-tet/main` at 399c835fb.

## What the MVP does

- A "Watch together" button in the voice call control bar opens a modal. You paste a link (`watch?v=`, `youtu.be/`, `shorts/`, `embed/`, `live/`, optional `t=`/`start=`), and you become the host of a new session.
- Everyone in the call who opens the call view sees a panel with the player, the host's name and the controls. Followers press "Join" once, because browsers, iOS Safari in particular, block playback without a tap.
- Before the YouTube script loads for the first time, each person agrees to YouTube's Terms of Service and to the privacy policies (see "Consent"). Until then the panel shows only the consent step.
- The host uses the normal YouTube controls. Play, pause and seek reach everyone. A follower who pauses or seeks on their own drops out of sync until they press "Sync now".
- The host can pass control to someone else and can end the session. If the host leaves the call, the remaining viewer with the lowest identity takes over, paused at the last position.
- While someone else in the call talks, the video volume drops to 35% and comes back when they stop. Each person can turn this off. It is on by default.
- In a P2P (mesh) voice call the button is disabled with a tooltip saying watch parties need a server call. The mesh engine drops data packets.

The YouTube player stays visible, at least 200x200 (the IFrame API reference requires that viewport), with its own controls and branding. We never hide, cover or block the player or its ads (YouTube API developer policies III.I.5 and III.I.6), and we never play from a player the user isn't looking at (III.I.9, see "Hidden page").

## Where the code goes

All new code lives in `fluxer_app/src/features/tetatet/watch_party/`. The folder `fluxer_app/src/features/tetatet/` is new.

| File | What it holds |
|---|---|
| `WatchPartyProtocol.ts` | Message types, constants, `encodeMessage` and `decodeMessage` with all validation. No imports from the app. |
| `WatchPartyLink.ts` | `parseYouTubeLink(text)` returns `{videoId, startSeconds}` or `null`. |
| `WatchPartyElection.ts` | `electHost`, `compareClaims` and the identity ordering. Pure. |
| `WatchPartySession.ts` | The session state machine. Pure, with an injected clock. Takes events, returns effects. |
| `WatchPartySync.ts` | Drift math and the follower and host loops: expected position, when to seek, echo suppression. Pure, uses the player interface. |
| `WatchPartyDucking.ts` | Decides the target volume from the speaking set. Pure. |
| `WatchPartyPlayer.ts` | The `WatchPartyPlayer` interface. |
| `YouTubeIframeApi.ts` | Loads `https://www.youtube.com/iframe_api` once and resolves when `YT.Player` exists. |
| `YouTubePlayerAdapter.ts` | Implements `WatchPartyPlayer` on a `YT.Player` with `host: 'https://www.youtube-nocookie.com'`. |
| `WatchPartyTransport.ts` | Binds to a LiveKit `Room`: data in and out, participant join and leave, active speakers. |
| `WatchPartyRuntime.ts` | The singleton MobX store. Follows `MediaEngine.room`, owns the session, the transport and the current player, and exposes what the UI renders. |
| `WatchPartyPrefs.ts` | The ducking toggle and the YouTube consent flag, persisted with `makePersistent` like `fluxer_app/src/features/voice/state/VideoVolume.ts:20`. |
| `WatchPartyMessages.ts` | Lingui `msg` descriptors for every string. |
| `WatchPartyButton.tsx` | The control bar button. |
| `WatchPartyStartModal.tsx` | The paste-a-link modal for starting a session. |
| `WatchPartyChangeVideoForm.tsx` | The inline link field the host uses to change the video. |
| `WatchPartyPanel.tsx`, `WatchPartyPanel.module.css` | The panel with the player and controls. |
| `*.test.ts` | Vitest tests next to the code they test (see "Tests"). |

The pure modules (`Protocol`, `Link`, `Election`, `Session`, `Sync`, `Ducking`) import nothing from React, MobX, Lingui or LiveKit, so vitest runs them in the `node` environment without mocks.

## LiveKit seam

### Getting the room

`MediaEngine.room` (`fluxer_app/src/features/voice/engine/MediaEngineFacade.ts:636`) returns `voiceEngineV2AppConnectionHostAdapter.room`. That reads `connectionState`, which is a MobX `observableRef` (`fluxer_app/src/features/voice/engine/v2/VoiceEngineV2AppConnectionHostAdapter.ts:211`, `:224`, `:231`). So a MobX `reaction(() => MediaEngine.room, ...)` sees every room change, and that is how `WatchPartyRuntime` binds and unbinds. No upstream file changes for this.

The runtime starts on first use. `ensureWatchPartyRuntime()` runs when `WatchPartyButton` first renders and installs the reaction once. The control bar renders whenever the call view or the compact call view is open, so the runtime is live before anyone can start or join a session. Someone who joins voice but never opens either view never receives messages. That is fine, because they never joined the session either.

I considered binding inside `bindRoomEvents` next to the screen-share negotiation (`fluxer_app/src/features/voice/engine/VoiceRoomEventBinder.ts:221-247`, called on `RoomEvent.Connected` at `:323` and undone on `Disconnected` at `:352`). It is the cleaner lifecycle, but it is a third upstream file in a busy area. If the reaction approach shows gaps during testing, that is the fallback, at two lines.

`WatchPartyTransport.bind(room)` waits until `room.state === ConnectionState.Connected` (or `RoomEvent.Connected`) before it sends anything. It unbinds on `RoomEvent.Disconnected` and whenever the reaction sees a different room.

A session belongs to one room. When the transport unbinds, the runtime drops its local session (a host sends `orphan` first if the room is still connected) and goes `idle`, so an old video and timeline never leak into the next call. A region hot-swap or a mesh/SFU conversion also produces a new `Room`. In that case the runtime keeps the session if the new room is for the same `guildId`/`channelId`, and re-sends `hello` (or, as host, `state`) once the new room connects. A reconnect keeps the same `Room`, so the reaction doesn't fire and `RoomEvent.Reconnected` handles it.

### Mesh rooms

`isVoiceMeshRoom(room)` (`fluxer_app/src/features/voice/engine/mesh/VoiceMeshRoom.ts:24`) is true for P2P calls. Their engine's `sendDataPacket` resolves without sending anything (`fluxer_app/src/features/voice/engine/mesh/VoiceMeshEngine.ts:272`), so `publishData` would fail silently. The runtime checks this first, and for a mesh room it sets `available = false` and does not bind. A call can convert between mesh and SFU through the hot-swap path, which creates a new `Room` (`VoiceEngineV2AppConnectionHostAdapter.ts:681`) and swaps it in (`:746`). The reaction re-evaluates on the swap.

`MediaEngine.connected` with `room === null` is a native voice session (`fluxer_app/src/features/voice/components/VoiceControlBar.tsx:981`). There is no data channel there either, so the feature is unavailable.

### Sending

The same call the screen-share code makes (`fluxer_app/src/features/voice/engine/ScreenSharePublicationMigration.ts:307`, `fluxer_app/src/features/voice/engine/ScreenShareCodecNegotiation.ts:758`):

```ts
await room.localParticipant.publishData(bytes, {
  reliable: true,
  topic: WATCH_PARTY_TOPIC,
  ...(to ? {destinationIdentities: [to]} : {}),
});
```

`VoiceEngineV2AppLiveKitExecutionAdapter.publishData` (`fluxer_app/src/features/voice/engine/v2/VoiceEngineV2AppLiveKitExecutionAdapter.ts:454`) wraps the same call for the voice engine's own use. It isn't exported as an app-level API, so we call `localParticipant.publishData` directly like the two screen-share modules do. Errors are caught and logged at debug level. A failed send during a reconnect is covered by the next heartbeat.

`livekit-client` is the vendored 2.22.3 (`fluxer_app/pkgs/livekit-client`). `LocalParticipant.publishData` (`fluxer_app/pkgs/livekit-client/src/room/participant/LocalParticipant.ts:1590`) wraps the payload in a `UserPacket` and hands it to the engine.

### Receiving

```ts
room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
  if (topic !== WATCH_PARTY_TOPIC || !participant) return;
  runtime.receive(participant.identity, payload);
});
```

This is the pattern in `ScreenSharePublicationMigration.ts:329-354` and `ScreenShareCodecNegotiation.ts:555-575`. The sender identity comes from `participant.identity`. The client doesn't check it: `Room.handleDataPacket` looks up `DataPacket.participantIdentity` in `remoteParticipants` (`fluxer_app/pkgs/livekit-client/src/room/Room.ts:1794-1797`). The guarantee comes from the SFU, which overwrites that field with the authenticated sender before forwarding. We deploy `livekit/livekit-server:v1.12.0` (pinned in the deploy repo's `images.lock`). Confirm in that tag's source that user packets get the server-side identity before relying on it, and recheck on every LiveKit upgrade. A packet whose participant isn't in `remoteParticipants` arrives with `participant === undefined` and is dropped. The payload never says who sent it, and the session ignores any identity claim that doesn't match the protocol rules below.

### Identities, join and leave

Identities are `user_<userId>_<connectionId>` (`fluxer_api/src/api/infrastructure/LiveKitService.ts:351`, parsed by `parseVoiceParticipantIdentity` in `fluxer_app/src/features/voice/utils/VoiceParticipantIdentity.ts:8`). One user can have more than one connection, and each connection is its own participant. The session works with full identities and uses the user id only to show a name. The API mints only `user_` identities for voice tokens (`LiveKitService.ts:352`), and the app already handles other identities separately (`VoiceRoomEventBinder.ts:397`). The session ignores any identity that doesn't start with `user_`.

- Local identity: `room.localParticipant.identity`.
- Present participants: `room.remoteParticipants` (a `Map` keyed by identity) plus the local one.
- Join and leave: `RoomEvent.ParticipantConnected` and `RoomEvent.ParticipantDisconnected`, as in `ScreenShareCodecNegotiation.ts:576-577`.
- `RoomEvent.Reconnected`: send `hello` again so the host re-sends state.

Display names come from the user id through the app's user store, the same way participant tiles do it (`fluxer_app/src/features/voice/components/VoiceParticipantRenderUtils.ts:9`).

### Active speakers

`RoomEvent.ActiveSpeakersChanged` gives the speaking participants (`VoiceRoomEventBinder.ts:579-586`, also used in `fluxer_app/src/features/voice/components/useVoiceCallTracksAndLayout.ts:92`). The transport subscribes to it directly and passes the set of identities, minus the local one, to `WatchPartyDucking`. The app's participant snapshots also carry `isSpeaking` (`fluxer_app/src/features/voice/engine/VoiceParticipantStateMachine.ts:13`), but they come from a version-counter store, not MobX, so the room event is simpler to consume.

### Encryption

Voice E2EE uses the `e2ee` room option (`VoiceEngineV2AppConnectionHostAdapter.ts:185`). In this livekit-client version data packets are encrypted only when data channel encryption is on (`fluxer_app/pkgs/livekit-client/src/room/RTCEngine.ts:1435`), which the app doesn't use. Watch party messages are therefore readable by the SFU. They carry a video id, positions and identities the SFU already knows, so I accept that. The privacy note should say so.

## UI entry points

Three upstream files change, each by one import and one element.

1. `fluxer_app/src/features/voice/components/VoiceControlBar.tsx`. Insert `<WatchPartyButton className={clsx(styles.button)} />` just before the "More options" tooltip at line 892, with its import next to the other voice component imports (about line 38). The button gets the bar's `styles.button` class, so it looks like its neighbours. It uses `Tooltip`, `FocusRing` and a Phosphor icon like the other buttons (`:892-911`). The same bar renders in the compact call view (`fluxer_app/src/features/voice/components/compact_voice_call_view/CompactVoiceCallViewInner.tsx:198`), so the button shows there too.
2. `fluxer_app/src/features/voice/components/VoiceCallView.tsx`. Insert `<WatchPartyPanel channel={channel} />` as the first child of the main content div at line 611, before the `hasRenderableTiles ? ...` branch at `:612`, with its import near `:51-53`. `.mainContent` is a flex column (`VoiceCallView.module.css:1239-1246`). The panel has a bounded height: `flex: 0 0 auto`, at most 60% of the main content, and the participant tiles get the rest. The player box is 16:9 with `min-width: 200px` and `min-height: 200px`. On narrow screens (a 320px viewport leaves about 288px after the mobile padding at `VoiceCallView.module.css:1087`, which would give a 162px-tall 16:9 box) the min-height wins and the video letterboxes inside the iframe. The panel renders nothing when there is no session.
3. `fluxer_app/src/features/voice/components/compact_voice_call_view/CompactVoiceCallViewInner.tsx`. Insert `<WatchPartyCompactPrompt channelId={channel.id} onOpenCallView={onFullscreenRequest} />` right after the control bar node, only when the view has a control bar. `onFullscreenRequest` is the callback the corner fullscreen button already calls to switch to the full call view (`handleToggleVoiceCallAppFullscreen`). The guild channel view passes it while the user is connected to that channel (`GuildChannelView.tsx:539`), and the DM view always does (`DMChannelView.tsx:381`). Both end in `VoiceCallFullscreen.open(scopeKey)`. The direct call bottom sheet on mobile and the sheet inside the full view pass nothing.

The smaller tile area can trip the grid's overflow measurement (`VoiceCallView.tsx:220-230`), which switches the grid layout to focus. That is upstream's own fallback for too little room, and we accept it while a session runs. Check it with four or more cameras in the browser test.

A menu item in `VoiceMoreOptionsMenu` (`fluxer_app/src/features/voice/components/VoiceSettingsMenus.tsx:630`) would hide the feature and needs a second edit for mobile in `VoiceMoreOptionsBottomSheet` (`fluxer_app/src/features/voice/components/bottomsheets/VoiceSettingsBottomSheets.tsx:354`), so I picked the bar button.

Behaviour of the button:

- No session: opens `WatchPartyStartModal`.
- A session exists: `WatchPartyRuntime.openCallView()`. If the panel is mounted, it scrolls to it. If the full call view is mounted but the panel isn't yet, it does nothing. In the compact view it calls the callback the compact view registered, which switches to the full call view, and then moves focus to the panel when it mounts. Without a callback it shows the toast "Open the call view to watch."
- Starting a session from the modal ends with the same `openCallView()`, so a host who starts from the compact view lands in the full call view with the player. The guild voice channel shows the compact view by default, so without this the host saw nothing after pressing Start.

`WatchPartyCompactPrompt` sits above the control bar of the compact view. While a session runs in this channel and no panel is mounted, it shows "Watch party in progress" and a button, "Open the call view to watch", that calls `openCallView()`. Without the callback it shows "Watch party in progress" alone. Followers are never switched without a tap: the prompt is how they find the player. The prompt lives in a `role="status"` region that is always mounted, so screen readers announce it when a session starts. The decisions are pure functions in `WatchPartyCallView.ts` with unit tests. Focus moves to the panel only if it mounts within 5 s of the switch, so a stale request can't pull focus later.

Opening the full view goes through upstream's fullscreen view state, which also asks the browser for fullscreen of the call view (the `fullscreenRequestNonce` effect in `VoiceCallView.tsx`). Our callers run inside the click handler of Start or of the prompt, so the browser gets a user gesture. Leaving browser fullscreen with Esc closes the full view and brings back the compact view with the prompt; the session keeps running.

Known gap: on mobile, a DM or group call lives in `DirectCallLobbyBottomSheet`, whose compact view gets no `onFullscreenRequest`, and that sheet offers no other way into the full call view. A session started there runs, but nobody on that layout can see the player; the prompt only says "Watch party in progress". Fixing it means passing `handleOpenVoiceCallFullscreenView` into the sheet from `DMChannelView.tsx` and `MobileBottomNav.tsx`, two more upstream edits, so it waits for a decision.
- Mesh room or native session: disabled, with a tooltip saying why.

The modal follows `fluxer_app/src/features/channel/components/modals/CategoryCreateModal.tsx`: `Modal` from `@app/features/app/components/dialogs/Modal`, `Input` from `@app/features/ui/components/form/FormInput`, `Button`, opened with `ModalCommands.push(modal(() => <WatchPartyStartModal />))`. It validates with `parseYouTubeLink` as you type and shows an error for anything else.

The panel shows:

- The consent step until the local user has agreed (see "Consent").
- The player in a `div` that `YT.Player` replaces with its iframe. `playerVars`: `enablejsapi: 1`, `playsinline: 1`, `origin: window.location.origin`, `start`. We don't set `controls: 0`, `rel`, `modestbranding` or anything that changes the player. In `onReady`, set `aria-label` on `player.getIframe()`, since a label on the replaced `div` doesn't carry over (the chat embed labels its iframe directly, `EmbedYouTube.tsx:254-261`).
- "Hosted by <name>", and "You are the host" for the host.
- Host only: "Change video" (opens a link field under the player, never a modal over it, and bumps `gen`), "Pass control" (a menu of members), "End".
- Followers: "Join" before the first tap, then "Sync now" when out of sync.
- The ducking toggle.
- Player errors from `onError`: 2 and 100 ("This video isn't available"), 101 and 150 ("The owner doesn't allow this video to be embedded"), 5 and anything else ("This video can't play here"), and 153 (missing referrer, see the desktop section). The session stays up. A host sees the message next to "Change video". A follower sees it in place of "Sync now" and stays a member, so a host can switch to a video that works.

Every element gets a `data-flx` attribute. Run the writer on our files only, `pnpm -C fluxer_app theming:data-flx:write src/features/tetatet/watch_party`, because with no path it walks all of `src` (`fluxer_app/scripts/add-data-flx-attributes.mjs:143-145`). Then `theming:data-flx:check`, which `lint` runs. Don't use native `title` attributes (see the comment in `fluxer_app/src/features/channel/components/embeds/media/EmbedYouTube.tsx:253`); use `aria-label` and the app's `Tooltip`.

### Consent

YouTube's developer policies require API clients to link YouTube's Terms of Service and to have users agree to a privacy policy before they use the feature (III.A.1, III.A.2). Our sign-up notice says people agree to the terms but never to the privacy policy (`fluxer_app/src/features/auth/flow/RegistrationLegalNotice.tsx:79-88`), so sign-up doesn't cover this.

The start modal and the panel show a consent step before anything loads from YouTube: a short line saying watch parties use YouTube API Services, links to the YouTube Terms of Service, the Google Privacy Policy and our privacy policy, and an "Agree and continue" button. The choice is stored per user with `makePersistent` in `WatchPartyPrefs`. Only after it does the runtime load `iframe_api` and create the player. For a first-time follower that means two taps, "Agree and continue" and then "Join", because the player has to be ready and cued before the tap that plays it.

This is a release gate as well as UI: our terms of use need a sentence saying users of watch parties agree to be bound by the YouTube Terms of Service, and the privacy page needs to say the feature uses YouTube API Services and send viewers' IP addresses to Google. Those pages live outside this repo, so track them with the release.

### Hidden page

III.I.9 forbids playing from a player that isn't displayed in the page the user is viewing. The panel already destroys its player on unmount. On top of that, the runtime listens to `document.visibilitychange`:

- Follower, page hidden: pause the local player without leaving `synced`. On visible, resync from the timeline (play or pause and seek as the follower loop says). The YouTube player's own resume needs no extra tap on desktop browsers. If `onAutoplayBlocked` fires, show "Join" again.
- Host, page hidden: pause the local player and treat the host as having no player mounted. The timeline keeps running, heartbeats go on (throttled by the browser), and nothing is broadcast as a pause, because this pause comes from the runtime, not the user. On visible, seek the host's player to the timeline and resume.

Electron reports `visibilitychange` when the window is minimised or hidden, so the desktop app is covered too.

When the panel unmounts, for example when you open a text channel while staying in the call, the runtime destroys the player and keeps the session. Leaving or switching the voice call ends the local session instead (see "Getting the room"). For the host, the session timeline becomes the clock, and heartbeats keep going from the extrapolated position. When the panel mounts again it creates a new player and syncs from the timeline.

## Strings

Lingui with source-text ids. Descriptors go in `WatchPartyMessages.ts` as `msg({message, comment})`, and components use `i18n._(...)` from `useLingui`, as `VoiceControlBar.tsx` does. The `comment` turns into the `#.` translator note in the catalogs.

Catalogs are `fluxer_app/src/features/i18n/locales/<locale>/messages.po` for 34 locales (`fluxer_app/lingui.config.js`). The compiled `messages.mjs` files are gitignored. `lingui compile --strict` runs in `typecheck` and fails on missing translations, so every locale needs every new msgid. Upstream fills all 34 in the same commit (see 6b38abb8c).

Steps:

1. `pnpm -C fluxer_app lingui:extract`. Check that the diff only adds our msgids. If `--clean` removes unrelated entries, put those back and add ours only.
2. `pt-BR`: Portuguese. `en-US` and `en-GB`: the source text. The other 31 locales: the English source text, so strict compile passes and those users see English.
3. `pnpm -C fluxer_app lingui:compile`.

The 34 `.po` files get one row in `tetatet/PATCHES.md`.

## CSP

The IFrame API loads `https://www.youtube.com/iframe_api`, which adds a second script, `https://www.youtube.com/s/player/<build>/www-widgetapi.vflset/www-widgetapi.js`. The player iframe is `https://www.youtube-nocookie.com/embed/<id>`. The iframe then loads its own scripts and media under its own origin, and our CSP doesn't apply to those. Confirm the list with a network capture in the first browser test.

A CSP source with a path ending in `/` matches that prefix, and one without matches the exact path, so these are the narrowest entries that work. Paths only hold on the first request: after a redirect, CSP matches on host alone (CSP3 "paths and redirects"). That makes the entries looser in practice, never stricter, so a YouTube redirect cannot break loading.

`https://www.youtube.com/embed/` and `https://www.youtube.com/s/player/` are already in upstream's `FRAME_SOURCES` for the chat embed. We leave them alone and add only the nocookie entry. The `/s/player/` script entry goes in `script-src`, where `www-widgetapi.js` needs it.

### Web: `fluxer_app_proxy/src/csp.rs`

```rust
const FRAME_SOURCES: &[&str] = &[
    "https://www.youtube.com/embed/",
    "https://www.youtube.com/s/player/",
    "https://www.youtube-nocookie.com/embed/",
];

const SCRIPT_SOURCES: &[&str] = &[
    "https://*.fluxer.app",
    "https://www.youtube.com/iframe_api",
    "https://www.youtube.com/s/player/",
];
```

These replace lines 98-101 and 120. Lines 284-286 and 331-332 add the constants to `script-src` and `frame-src`. Add a unit test in the file's `mod tests` (`:417`) that the SPA policy contains both script entries and the nocookie frame entry and no bare `https://www.youtube.com`.

`FLUXER_CSP_EXTRA_SCRIPT_SRC` and `FLUXER_CSP_EXTRA_FRAME_SRC` (`fluxer_app_proxy/src/config.rs:381-383`) could do this from deploy config. I'd rather keep it in code, because the feature doesn't work without it.

### Desktop: `fluxer_desktop/src/main/LocalAppCSP.ts`

The same three entries: `FRAME_SOURCES` at lines 7-10 and `SCRIPT_SOURCES` at line 27.

### How the desktop app loads the web bundle

The desktop app doesn't load `chat.tetatet.app.br` as a page. It serves a renderer bundled at build time from its own `fluxer-app://app/` origin (`packages/desktop_ipc/src/LocalAppRouteContract.ts:3-7`) through a protocol handler. That handler sets `buildLocalAppCSP` on the index response (`fluxer_desktop/src/main/LocalAppFileRequestHandler.ts:152-155`). Our desktop builds keep the module feed off (`.github/workflows/desktop.yaml:5`, `:311`), so the bundled renderer is all a desktop user ever runs. Two consequences:

- The proxy CSP doesn't apply on desktop. `LocalAppCSP.ts` does, and it needs the same change.
- Desktop users get the watch party only with the next desktop release, not with the web deploy.

The desktop also has to make YouTube accept the embed. YouTube rejects embeds without an http(s) referrer, and the app's origin is `fluxer-app://`. `DesktopRuntimeSecurity` rewrites the `Referer` of subframe requests to `https://www.youtube.com/embed/*` to `STABLE_APP_URL` (`fluxer_desktop/src/main/DesktopRuntimeSecurity.ts:10-15`, `:117-138`, `:141-147`). The nocookie host isn't covered. So `DesktopRuntimeSecurity.ts` gets `https://www.youtube-nocookie.com/embed/*` added to the URL patterns and to `isYouTubeEmbedFrameURL`. A test like the existing ones checks the rewrite.

`STABLE_APP_URL` is `https://web.fluxer.app` (`fluxer_desktop/src/common/Constants.ts:17`), and `tetatet/PATCHES.md` keeps it that way on purpose because it detects Fluxer's own origin. Sending it as our referrer would tell YouTube the player runs on Fluxer. For nocookie embeds, the rewrite uses `https://chat.tetatet.app.br/` instead, the same origin the desktop opens by default (`DesktopRuntimeDiscovery.ts`). Upstream's `www.youtube.com/embed` rewrite for chat embeds stays as it is. Without any referrer the player fails with error 153.

Whether the IFrame API's `postMessage` handshake works with a `fluxer-app://app` parent origin is unknown. If it doesn't, the desktop shows the panel with a "Watch parties work in the browser for now" note, and we fix it after the MVP.

## Protocol

Topic `tt-watch-party`. Payload is UTF-8 JSON, one message per packet, reliable delivery. LiveKit's reliable channel is ordered per sender, but there is no order between senders.

### Constants

| Name | Value | Use |
|---|---|---|
| `WATCH_PARTY_TOPIC` | `'tt-watch-party'` | LiveKit topic |
| `PROTOCOL_VERSION` | `1` | `v` field |
| `MAX_PAYLOAD_BYTES` | `4096` | Larger payloads are dropped before `JSON.parse` |
| `MAX_MEMBERS` | `64` | Size of `members` |
| `MAX_IDENTITY_LENGTH` | `128` | Per identity |
| `MAX_POSITION_SECONDS` | `100_000_000` | Live streams report time since stream start |
| `MAX_GEN` | `2_147_483_647` | |
| `GEN_MAX_STEP` | `2` | Largest `gen` increase accepted over the one we hold, see "Conflicts" |
| `HOST_POLL_MS` | `500` | Host reads its player |
| `HEARTBEAT_MS` | `5000` | Host re-sends state when nothing changed |
| `HOST_JUMP_THRESHOLD_S` | `0.75` | Host broadcasts when its player differs from the previous sample's extrapolation by more |
| `STALL_BACKOFF_MS` | `5000` doubling to `30000` | Follower stops correcting after seeks that don't take, see "Follower loop" |
| `FOLLOWER_TICK_MS` | `1000` | Follower checks drift between messages |
| `PLAYING_DRIFT_S` | `0.9` | Follower seeks when playing and drift is larger |
| `SEEK_LEAD_S` | `0.25` | Added to the seek target to cover seek time |
| `PAUSED_DRIFT_S` | `0.6` | Follower seeks when paused and drift is larger |
| `ECHO_SUPPRESS_MS` | `900` | Own player events ignored after a programmatic command |
| `HOST_SILENCE_MS` | `15000` | Three missed heartbeats, see "Election" |
| `HELLO_REPLY_MIN_MS` | `2000` | Host answers `hello` from one sender at most this often |
| `ENDED_SID_TTL_MS` | `60000` | Minimum time an ended `sid` stays dead; in practice ended sids are kept until the transport unbinds, capped at 256 entries (oldest dropped first). Ending a `sid` also forgets that this client joined it, so a replay after eviction needs a new tap |
| `RATE_LIMIT` | 20 messages/s, burst 40, per sender | Client-side token bucket on handling: excess is dropped before parsing. It bounds our CPU work, not the traffic; the packets have already crossed the SFU |
| `DUCK_VOLUME_RATIO` | `0.35` | |
| `DUCK_RELEASE_MS` | `600` | Wait after the last speaker stops before restoring volume |

### Field rules

Every message is a plain JSON object with `v === 1` and a known `type`. Unknown fields are ignored. Values that break a rule drop the whole message. Validation never copies the parsed object; it builds a new typed one.

| Field | Rule |
|---|---|
| `sid` | string matching `^[A-Za-z0-9_-]{16}$`. Made from 12 bytes of `crypto.getRandomValues`, base64url |
| `gen` | integer, `1 <= gen <= MAX_GEN` |
| `host` | string, at most `MAX_IDENTITY_LENGTH`, matching `^user_\d{1,20}_[\x21-\x7e]{1,100}$` |
| `videoId` | string matching `^[A-Za-z0-9_-]{11}$` |
| `playing` | boolean |
| `position` | finite number, `0 <= position <= MAX_POSITION_SECONDS` |
| `rate` | finite number, `0.25 <= rate <= 2` |
| `sentAt` | finite integer, `0 < sentAt < 10^14`. Logged for debugging, never used in sync math, because clocks differ between machines |
| `members` | array of at most `MAX_MEMBERS` distinct strings, each valid as `host` |

### Messages

`state`, from the host:

```json
{"v":1,"type":"state","sid":"...","gen":3,"host":"user_1_a","videoId":"dQw4w9WgXcQ","playing":true,"position":61.2,"rate":1,"sentAt":1798500000000,"members":["user_1_a","user_2_b"]}
```

Accepted only when `host` equals the sender identity. The host sends it when play state changes, when the video changes, when the playback rate changes (`onPlaybackRateChange`), when its player jumps more than `HOST_JUMP_THRESHOLD_S`, when `members` changes, every `HEARTBEAT_MS` otherwise, and as a directed reply to `hello`. A new session is a `state` with a new `sid` and `gen: 1`.

`hello`, from anyone, broadcast: `{"v":1,"type":"hello","sid":"..."}`, where `sid` is optional. Sent when the transport binds, after `Reconnected` and when the panel mounts. The host answers with a directed `state`. Nobody else answers.

`ack`, from a viewer, broadcast: `{"v":1,"type":"ack","sid":"...","gen":3}`. Sent when someone presses "Join", or for the host when it starts the session. The host adds the sender to `members` if it is a present `user_` participant and broadcasts `state` right away, so the new list doesn't wait for the next heartbeat. Every other client applies the same rule to its own copy of `members`, so an `ack` that lands just before the host drops out still counts in the election. The next `state` from the host replaces the local copy.

`host`, from the current host: the same fields as `state`, with `host` set to the new host and `gen` one higher. Accepted only when the sender is the current host, `gen === current.gen + 1` and the new host is in `members` and present. Everyone, including the new host, takes the snapshot from this message, so there is no gap. The new host then sends `state` as usual.

`orphan`, from the current host: `{"v":1,"type":"orphan","sid":"...","gen":3}`. The host is stepping down without naming anyone. This starts an election as if the host had left.

`end`, from the current host: `{"v":1,"type":"end","sid":"...","gen":3}`. Everyone closes the session and adds `sid` to the ended list, kept until the transport unbinds (at least `ENDED_SID_TTL_MS`). Any message with an ended `sid` is dropped. A fixed 60 s window isn't enough: a follower that missed the `end` can elect itself once LiveKit reports the old host gone, which can take longer than that, and its `state` would revive the session. Only the host can end the session in the MVP.

### Versioning

A message with `v !== 1` is dropped and logged once per sender. The Full phase adds message types (`queue`, `request-control` and so on). Unknown types are dropped, so an MVP client next to a Full client keeps working for the MVP features. A change that MVP clients would misread bumps `v`.

## Session rules

### Roles

Each client is in one of: `idle` (no session known), `host`, or `follower`. A follower is `pending` until the first "Join" tap, then `synced`, or `detached` after its own play, pause or seek. "Sync now" goes from `detached` back to `synced`.

### Timeline

The session keeps `{videoId, playing, position, rate, anchor}`, where `anchor` is the local clock time when `position` was true. The expected position is `position + rate * (now - anchor) / 1000` while playing and `position` while paused. Followers set `anchor` to the time they received the message. The host sets it when it reads its player. This is the same clock for both roles, so the host can keep heartbeats going with no player mounted.

Followers apply `rate` with `setPlaybackRate`, again after every load or cue (those reset the rate to 1), and believe it only once `onPlaybackRateChange` reports it. A follower whose player doesn't offer that rate (`getAvailablePlaybackRates`) keeps 1 and is marked `detached`.

Anchoring at receive time leaves a follower behind by the delivery delay. Over the SFU that is tens of milliseconds, well inside the 0.9 s and 0.6 s thresholds, so the MVP doesn't correct for it. `sentAt` can't, because the clocks differ.

### Host loop

Every `HOST_POLL_MS`, if a player is mounted:

1. Read `getPlayerState()`, `getCurrentTime()` and `getPlaybackRate()`.
2. Inside `ECHO_SUPPRESS_MS` after a command the runtime issued itself, skip.
3. `BUFFERING`, `UNSTARTED` or `CUED`: skip steps 4 to 6 and leave the timeline where the last good sample put it. A stalled player isn't a seek.
4. Playing became true or false, or the rate changed: update the timeline, broadcast.
5. `|current - expected| > HOST_JUMP_THRESHOLD_S`, where `expected` extrapolates the previous sample: the host seeked. Update, broadcast. Comparing against the previous sample, not the last broadcast, keeps the threshold low without false alarms, so a 1 s seek reaches everyone within a poll instead of at the next heartbeat.
6. Otherwise, re-anchor the timeline on this sample, and broadcast if `HEARTBEAT_MS` passed since the last send.

`ENDED` becomes `playing: false` at the end position. With no player mounted (or the page hidden), only the heartbeat in step 6 runs, from the extrapolated timeline.

When a host's own player stalls and then resumes behind the timeline, step 5 sees the gap and broadcasts the new position, and followers seek back to it. That is the host being the clock. Holding everyone while one person buffers is the Full phase's buffering hold.

### Follower loop

On each accepted `state` and every `FOLLOWER_TICK_MS`, when `synced` and the player is ready:

- Own player `BUFFERING`: do nothing this tick. Calling `play()` or seeking again while it loads only restarts the load.
- Playing: if the player isn't playing, `play()`. If `|drift| > PLAYING_DRIFT_S`, `seekTo(expected + SEEK_LEAD_S)`.
- Paused: if the player is playing, `pause()`. If `|drift| > PAUSED_DRIFT_S`, `seekTo(expected)`.
- Different `videoId`: `loadVideoById(videoId, expected)` only when the host is playing and we are `synced`. Otherwise `cueVideoById(videoId, expected)`, because `loadVideoById` starts playback by itself.

Stall back-off: if two corrective seeks in a row don't bring the player within `PLAYING_DRIFT_S` by the next tick, stop correcting for `STALL_BACKOFF_MS`, doubling up to 30 s, and reset once a tick finds the player in sync. The IFrame API doesn't tell us when an ad is playing, and ads play per viewer at different times. Without the back-off a follower in an ad would get a `seekTo` every second, which may interfere with the ad (III.I.5). With it, the follower lets the ad finish and catches up afterwards.

Every command sets `suppressUntil = now + ECHO_SUPPRESS_MS`. A player event outside that window that disagrees with the timeline (a pause while the host plays, a jump of more than `PLAYING_DRIFT_S`) moves the follower to `detached`. Nothing is sent to others. A seek into video that is already buffered can finish without any state event, so each tick that finds the player in sync, with no command in flight, keeps its position. If the next tick finds the player more than `PLAYING_DRIFT_S` (`PAUSED_DRIFT_S` while paused) away from that position extrapolated, in the same player state and outside the echo window, that is a user seek too and the follower detaches instead of seeking back. A `BUFFERING` state or any command clears the saved position.

"Join" runs inside the tap handler, without awaiting anything first: `seekTo(expected)`, then `playVideo()` if the host is playing. iOS only allows playback that starts inside the gesture. So the player is created and cued when the panel mounts (after consent), before the tap. If the player still fires `onAutoplayBlocked`, for the Join tap or for any later `playVideo`/`loadVideoById` the follower loop issues, the follower goes back to `pending` and the panel shows "Join" again. It doesn't retry on its own.

### Election

`members` comes from the host's last `state`, plus any `ack` the client has seen since (see `ack`). Each client also removes identities as it sees `ParticipantDisconnected`.

Only members are candidates. A `pending` viewer, who never pressed "Join", isn't one. After an election it keeps the session and follows the new host's `state`. If no member is left, everyone goes `idle`, pending viewers included. That is on purpose: a viewer who never joined shouldn't end up hosting.

An election starts when:

- the host's identity gets `ParticipantDisconnected`, or
- an `orphan` arrives from the host, or
- no `state` has come for `HOST_SILENCE_MS` and the host isn't in the room's participant list.

A silent host that is still in the room keeps the role. Followers keep extrapolating. Browsers throttle timers in hidden tabs, so a host in a background tab can go quiet for a while, and taking control away from someone still present would cause more confusion than the stall.

`electHost(members, present, departed)` returns the smallest identity, by JavaScript string comparison, among `members` that are present and not `departed`. Each client computes this on its own and gets the same answer when their views agree. If the result is the local identity, the client becomes host with `gen = old gen + 1`, `playing: false` and the position extrapolated to the moment of the election, and it broadcasts `state` immediately. Everyone else waits for that `state`. If nobody is left, the session goes `idle`.

### Conflicts and split brain

Two claims can collide: two people start a session at the same time, or two clients each elect themselves because their member lists differed. Each client compares the claim it holds with the incoming one, using `compareClaims`:

1. Higher `gen` wins.
2. Same `gen`: the lower `host` identity wins (string comparison). This matches the election, which also picks the lowest identity.
3. Same `gen` and `host` but different `sid` cannot come from one honest client. Take the lower `sid`.

Claims are compared even when the `sid` differs. That resolves two simultaneous starts the same way as a split election.

A host that loses stops hosting and becomes a follower of the winner, `pending` if it had not tapped yet in that session. It sends nothing else. A host that receives a losing claim re-sends its own `state` right away, so the other side learns it lost.

A `state` from the current `sid` and `gen` whose sender isn't the current host is a conflict like any other and goes through `compareClaims`. A `state` with a lower `gen` than ours is dropped, and if we are host we re-send ours.

Bounded generations: while a client holds a session, it drops any claim, for its own `sid` or another, whose `gen` is more than `GEN_MAX_STEP` above the `gen` it holds. Honest clients only ever go up by one (a handoff, an election or a video change), and the extra step covers a missed message. Without the bound, one `state` at `MAX_GEN` would win every comparison and leave no room for a handoff or election, which needs `gen + 1`. An `idle` client accepts any valid `gen`, since it has nothing to compare against. If an honest `gen + 1` would exceed `MAX_GEN`, the host starts a new `sid` at `gen: 1` instead. With the bound, that takes billions of steps.

Who may outbid the host: a higher claim on the same `sid` only wins when its sender has been a member of that `sid` (in `members` now, or at any point since the client picked the session up, so a member who dropped out and came back still settles a split election). A claim on another `sid` only wins when both sides are at `gen: 1`, which is the simultaneous-start case; the restart rules above cover the rest. A losing claim is dropped, and a host re-sends its own `state` as usual.

What one member can do: anyone in the call who pressed "Join" can claim to be host with `gen + 1` and take over, then change the video, seek or end the session. The SFU vouches for the sender identity (see "Receiving"), but nothing stops a member from bumping `gen` one step at a time. For a private group of friends that is acceptable. It is the same trust model as voice itself, where anyone in the call can talk over everyone. A takeover shows up in the panel as "Hosted by <name>", so everyone can see who did it. The rate limit bounds how much work a flood costs each client. It doesn't stop the flood itself, which would need limits at the SFU.

## Volume ducking

`WatchPartyDucking` takes the remote speaker set, the toggle and the clock, and returns `duck` or `normal`. It switches to `duck` as soon as anyone else speaks, and back to `normal` `DUCK_RELEASE_MS` after the last one stops.

On `duck`, the runtime reads `getVolume()` as the base, then calls `setVolume(round(base * 0.35))`. On `normal`, if the volume is still the value we set, it restores the base. If the user changed the volume in the YouTube controls in between, we leave their value alone. The local user's own speech doesn't duck.

## Tests

Vitest, `environment: 'node'`, files matching `src/**/*.test.ts` (`fluxer_app/vitest.config.ts`). Only `.ts`, so component tests in `.tsx` would not run. Tests go next to the code with the same base name, as in `fluxer_app/src/features/theme/bundled/BundledThemes.test.ts`, and import from `vitest`. Run with `pnpm -C fluxer_app test`.

- `WatchPartyLink.test.ts`: all link shapes, `t=` in `90`, `1m30s` and `1h2m3s` forms, `start=`, hosts with and without `www.` and `m.`, `music.youtube.com`, and rejection of other hosts, `javascript:` URLs, ids of the wrong length and junk.
- `WatchPartyProtocol.test.ts`: round trips, and rejection of every bad field: oversized payloads, `NaN`, `Infinity`, negative positions, out-of-range `rate`, fractional `gen`, long identities, duplicate members, `__proto__` keys, wrong `v`.
- `WatchPartyElection.test.ts`: lowest present member wins, departed host excluded, pending viewers excluded, an `ack` seen just before the host leaves counts, nobody left, `compareClaims` ordering, claims beyond `GEN_MAX_STEP` dropped, `MAX_GEN` rollover to a new `sid`.
- `WatchPartySession.test.ts`: start, late join through `hello`, host replies rate-limited, `ack` triggers an immediate `state`, pass control, orphan, host disconnect, ended sid stays dead past 60 s until unbind, split brain from both sides, stale `gen` triggers a re-send, non-host `state` rejected, a jump to `MAX_GEN` ignored, session dropped on room change and kept on a same-channel hot-swap.
- `WatchPartySync.test.ts`: a fake player and a fake clock. Drift thresholds while playing and paused, the seek lead, playback rate in the extrapolation, echo suppression window, `detached` on a user pause, "Sync now", host jump detection against the previous sample, host buffering not broadcast as a seek, follower idle while buffering, `cueVideoById` for a paused video change, stall back-off, autoplay blocked back to `pending`, page hidden for host and follower, heartbeat timing, host with no player.
- `WatchPartyDucking.test.ts`: duck on remote speech, ignore local speech, release delay, toggle off, user volume change during duck.

The UI and the YouTube adapter are checked by hand and with Playwright in two browser contexts in the same call: consent, start, join, play, pause, seek, rate change, pass control, hide the host's tab, close the host's tab, end. The run should also capture network requests to confirm the CSP list and check the console for CSP violations. The repo has no Playwright setup (`fluxer_app/package.json` runs only vitest), so this is a script run from outside the repo against a local or UAT instance, and its screenshots and video go in the PR as evidence. Adding Playwright to the repo is not part of this work.

## Upstream files touched

| File | Change |
|---|---|
| `fluxer_app/src/features/voice/components/VoiceControlBar.tsx` | Import and render `WatchPartyButton` before "More options" |
| `fluxer_app/src/features/voice/components/VoiceCallView.tsx` | Import and render `WatchPartyPanel` first in the main content |
| `fluxer_app/src/features/i18n/locales/*/messages.po` (34 files) | The new msgids |
| `fluxer_app_proxy/src/csp.rs` | Nocookie frame source, two script sources, a test |
| `fluxer_desktop/src/main/LocalAppCSP.ts` | The same sources |
| `fluxer_desktop/src/main/DesktopRuntimeSecurity.ts` | Referrer rewrite for nocookie embeds |
| `tetatet/PATCHES.md` | One row per file above |

## Risks and unknowns

- **Third-party script in our origin.** `iframe_api` and `www-widgetapi.js` run with full access to the page, including the session token in storage. The scoped entries limit what can load, not what it can do once loaded. Google serves it, and we load it only after consent and when a session exists, but it is still the first non-Fluxer script in `script-src`. The MVP accepts this risk explicitly. The better way out is to isolate the API: a small relay page on a separate origin with no app credentials (for example a static page on its own `tetatet.app.br` subdomain) loads `iframe_api`, hosts the player, and talks to the app over a documented `postMessage` contract of our own, behind the same `WatchPartyPlayer` interface. That needs a new origin in the deploy, so it is out of the MVP. Talking to the YouTube iframe directly with its undocumented `postMessage` format is not an option, since it may change without notice.
- **Desktop.** The `fluxer-app://` origin may break the IFrame API handshake, and desktop users only get the feature with a desktop release. Unverified until we test a desktop build.
- **Voice on UAT.** The Q12 research said UAT couldn't run voice. If that still holds, the UAT check covers the panel and CSP only, and the sync check needs a test guild on prod after a release. Check this before the UAT deploy.
- **Deafened users.** The voice token sets `canSubscribe: !deaf` (`LiveKitService.ts:145`). I haven't confirmed whether the SFU still delivers data packets to a participant without subscribe permission. If it doesn't, a deafened member stops receiving state. `canPublishData` isn't set, so it takes LiveKit's default of true.
- **LiveKit leave detection.** An unclean disconnect, like a closed laptop, reaches others only after LiveKit's departure timeout, which can be tens of seconds. Followers keep playing from the timeline until then, which is fine. The new host then resumes paused.
- **Layout.** The bounded panel shrinks the tile area, so the grid's capacity measurement (`onGridCapacityChange`) can switch to focus layout sooner (see "UI entry points"). We accept that. If it looks wrong in testing, the fallback is to show the tiles as a strip under the panel while a session runs, which means more lines in `VoiceCallView.tsx`.
- **iOS Safari.** Inline playback needs `playsinline: 1`, and `playVideo()` has to run inside the tap. Not tested on a device yet.
- **Live streams and ads.** Live streams with DVR report large positions and may not seek where asked. Ads play per viewer and at different times, so followers drift during an ad and catch up after, with the stall back-off keeping seeks away during it. We don't try to skip or hide ads. Whether a `seekTo` during an ad affects the ad is not documented; check it in the browser test.
- **Catalog drift.** `lingui extract --clean` may touch unrelated entries if the catalogs aren't in sync with the source. Review that diff by hand.
- **Privacy.** Each viewer's browser contacts YouTube once they agree and the panel mounts, so Google sees their IP. The nocookie host delays cookies until playback, by Google's description, which I haven't verified. The privacy page and terms need their lines before release (see "Consent").
- **Policy.** Driving play, pause, seek and rate through the official API should be within the YouTube developer policies. The policy page has no rule on syncing playback or on volume, but we change nothing about the player itself, and the hidden-page pause and the stall back-off cover III.I.9 and III.I.5.
