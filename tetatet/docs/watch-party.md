# YouTube watch party

Design for issue #197. People in a voice call paste a YouTube link and watch it together. Each person runs their own YouTube player. One person, the host, is the clock, and the others follow it over LiveKit data messages in the voice room. There is no server state, no YouTube API key and no search.

Most of this document covers the MVP. The Full phase (a queue with autoplay, asking for control, a buffering hold, a captions toggle and the player in the mobile DM call sheet) is designed in "Full phase" at the end.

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

A message with `v !== 1` is dropped and logged once per sender. The Full phase adds message types and optional fields and keeps `v: 1` (see "Full phase: protocol"). Unknown types are dropped, so an MVP client next to a Full client keeps working for the MVP features. A change that MVP clients would misread bumps `v`.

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

# Full phase

Design for the rest of issue #197, built on the MVP above (`feat/watch-party`, PR #217). Line numbers in this part are from `feat/watch-party-full` at e2771310d.

The Full phase adds:

1. A shared queue. Any member adds a YouTube link, the host reorders and removes, and the host's client plays the next item when a video ends, if the host turned autoplay on.
2. Asking for control. A follower raises a hand, the host gets a prompt that doesn't block anything, and accepting passes control.
3. A buffering hold. When a member's player stalls, the host pauses everyone for at most 10 s and then resumes everyone together.
4. A captions toggle, per person, not synced.
5. The player in the mobile DM and group call sheet, which the MVP can't show (see "Known gap" under "UI entry points").

The YouTube rules don't change: the player stays visible with its own controls and branding, nothing covers it, nothing plays from a player nobody sees, and there is still no search and no API key.

## Full phase: code layout

New pure modules, each with a vitest file next to it and an injected clock:

| File | What it holds |
|---|---|
| `WatchPartyQueue.ts` | The queue model: add rules, host edits, autoplay advance, revision counter |
| `WatchPartyControlRequests.ts` | Open requests on the host side, cooldowns, expiry, and the requester's own state |
| `WatchPartyHold.ts` | The buffering hold: who is waiting, when a hold starts and ends, the anti-oscillation limits |
| `WatchPartyCaptions.ts` | When to apply the captions preference to a player |

Also new: `WatchPartyQueueList.tsx` (the queue rows), `WatchPartyProtocolMvp.fixture.ts` (the frozen MVP decoder for the mixed-version tests), and two test files, `WatchPartyProtocolFull.test.ts` and `WatchPartySessionFull.test.ts`, so the MVP tests stay as they were. The player stack and the visibility rule went into `WatchPartyCallView.ts`, next to the other call view decisions.

`WatchPartySession` owns one instance of each and routes messages to them. `WatchPartyProtocol` gets the new message types and fields. The runtime, the adapter and the panel get the wiring and the UI. Nothing in the pure modules imports React, MobX, Lingui or LiveKit, same as the MVP.

## Full phase: protocol

The topic stays `tt-watch-party` and `v` stays `1`. Every addition is either a new message type, which an MVP client drops with reason `type` before it touches the session, or an optional field on `state` (and `caps` on `hello` and `ack`), which the MVP decoder never reads because `readStateFields` builds a new object from the fields it knows (`WatchPartyProtocol.ts:104-128`). Nothing an MVP client still reads changes meaning, so there is no reason to bump `v`. Bumping it would make every MVP client drop every message from a Full host, which is worse.

### New fields on `state`

| Field | Rule | Meaning |
|---|---|---|
| `caps` | optional array of at most 8 distinct strings matching `^[a-z-]{1,16}$`. Unknown strings are kept out of the typed result, not rejected | What the sender's client supports. Full sends `["queue","control","hold"]`. Missing means `[]`, an MVP host. Sent on `state`, `hello` and `ack`, never on `host` (see below) |
| `hold` | optional boolean, default `false` | `true` while the host holds everyone for buffering. `playing` is `false` during a hold |
| `qrev` | optional integer, `0 <= qrev <= MAX_GEN` | Revision of the host's queue, so a follower can tell its copy is stale |

`hello` and `ack` also get the optional `caps`, so the host knows which members run a Full client (used by "Pass control", see "Mixed versions").

`hold` is part of the host's session state, not of one message. Every `state` the host sends while a hold is on carries `hold: true`: the one that starts it, heartbeats, directed `hello` replies and re-sends after a conflict. A Full follower that gets a `state` without `hold` treats the hold as over, so leaving it out of a heartbeat would resume that follower early. The host sends the field only while it is `true`, to save bytes.

`caps` describes the sender. A `host` message is sent by the old host and names someone else, so it carries no `caps`. After a handoff, Full followers hide the queue, "Ask for control" and hold reporting until the new host's own first `state` says what it supports.

Size, measured with `JSON.stringify` and `TextEncoder` as `encodeMessage` does (`WatchPartyProtocol.ts:167-169`): the MVP's own worst case (64 members, 20-digit user ids, a 30-character connection id, `gen` and `qrev` at `MAX_GEN`, a 17-digit `position`) is 4,023 bytes, and with the Full fields (`caps` and `qrev`, `hold` left out as above) 4,075, only 21 bytes under `MAX_PAYLOAD_BYTES = 4096`. Real connection ids are two words joined by a hyphen (`generateConnectionId`, `fluxer_api/src/api/words/Words.ts:6`), at most 27 characters with the current word lists, which gives 3,828 bytes for MVP and 3,880 for Full. (An earlier count of 3,893 and 4,088 included `"hold":false`, which is never sent.) Two consequences:

- A test encodes the 64-member Full `state` with 27-character connection ids built from the longest words in those lists and asserts it stays under the limit.
- The host checks the size of each `state` before sending. If it is over `MAX_PAYLOAD_BYTES`, it drops `caps` and `qrev` and tries again, and if it is still over, it logs locally instead of sending a packet every receiver would drop. Followers then treat the host as having no `caps` until a `state` with them fits. A pending add goes back to the form and a pending control request ends, as they would under an MVP host.

### New messages

`queue`, from the host, broadcast:

```json
{"v":1,"type":"queue","sid":"...","gen":3,"qrev":7,"autoplay":true,"items":[{"videoId":"dQw4w9WgXcQ","by":"123456789012345678","start":90}]}
```

Accepted only from the current host, for the current `sid` and `gen`. It replaces the follower's copy wholesale. Rules: `qrev` as above, `autoplay` boolean, `items` an array of at most `MAX_QUEUE_ITEMS`. Each item has `videoId` (the MVP regex), `by` (the adder's user id, `^\d{1,20}$`, used only to show a name) and an optional `start` (integer, `0 <= start <= MAX_POSITION_SECONDS`). Duplicate `videoId`s drop the message. The item carries the user id and not the full identity because 50 identities would not fit in 4096 bytes. With user ids, the worst case is 3,709 bytes, and a test pins that.

`queue-add`, from a member, directed to the host: `{"v":1,"type":"queue-add","sid":"...","videoId":"...","start":90}`. No `gen`, so an add survives a video change. The host's rules are in "Queue".

`queue-nack`, from the host, directed to the adder: `{"v":1,"type":"queue-nack","sid":"...","videoId":"...","reason":"full"}`, with `reason` one of `full`, `duplicate`, `limit`, `rate`. Only so the adder's form can say why nothing happened. An add that works shows up in the next `queue`.

`control-request`, from a member, directed to the host: `{"v":1,"type":"control-request","sid":"...","gen":3}`.

`control-reply`, from the host, directed to the requester: `{"v":1,"type":"control-reply","sid":"...","gen":3,"reason":"declined"}`, with `reason` one of `declined`, `expired`, `busy`. An accepted request has no reply: the MVP `host` message is the answer.

`buffering`, from a member, broadcast: `{"v":1,"type":"buffering","sid":"...","gen":3,"waiting":true}`. Broadcast and not directed, so every Full client can show who everyone is waiting for without the host listing names in `state`, which has no room for them.

Directed messages use `destinationIdentities`, as the MVP's `hello` reply does. A destination only routes a packet; it proves nothing about who sent it. So `queue`, `queue-nack` and `control-reply` are dropped unless the sender identity (from LiveKit, `WatchPartyTransport.ts:43-45`) is the current host, and `queue-nack` and `control-reply` also unless we have an add or a request open with that host. All the general MVP rules apply to the new types: the size limit before parsing, the per-sender token bucket, ended `sid`s dropped, a fresh typed object built from validated fields, unknown fields ignored.

### New constants

| Name | Value | Use |
|---|---|---|
| `MAX_QUEUE_ITEMS` | `50` | Queue length |
| `MAX_QUEUE_ITEMS_PER_SENDER` | `10` | Items one user can have in the queue at once. The host has no limit |
| `QUEUE_ADD_MIN_MS` | `2000` | Accepted adds per user at most this often |
| `QUEUE_SEND_MIN_MS` | `250` | The host coalesces queue changes into one `queue` per window |
| `QUEUE_RESYNC_MIN_MS` | `5000` | A follower with a stale `qrev` sends `hello` at most this often |
| `AUTOPLAY_DELAY_MS` | `1500` | Wait after the end before the next item loads |
| `CONTROL_REQUEST_TTL_MS` | `30000` | A request expires unanswered |
| `CONTROL_REQUEST_COOLDOWN_MS` | `30000` | After a request ends (declined, expired, the requester left), the same user's next one is ignored for this long |
| `MAX_OPEN_CONTROL_REQUESTS` | `4` | More get `busy` |
| `BUFFER_REPORT_DELAY_MS` | `1000` | A stall must last this long before a follower reports it |
| `BUFFER_REPORT_MIN_MS` | `1000` | The host accepts `waiting: true` from one sender at most this often. `waiting: false` is always accepted |
| `HOLD_READY_AHEAD_S` | `3` | A waiting player counts as ready when this much is buffered past the hold position |
| `HOLD_MIN_MS` | `1000` | Shortest hold |
| `HOLD_MAX_MS` | `10000` | Longest hold, then everyone continues |
| `HOLD_COOLDOWN_MS` | `5000` | After a hold ends, no new hold for this long |
| `MAX_HOLDS_PER_MINUTE` | `3` | Sliding 60 s window, for the whole session |
| `HOLD_REPEAT_LIMIT` | `2` | Holds one member may cause in 60 s before they're left out |
| `HOLD_EXCLUDE_MS` | `60000` | How long a member is left out of holds after a timeout or too many holds |

"Per user" and "per sender" in the queue, request and hold limits mean the user id taken from the sender identity (`user_<id>_<connection>`, vouched for by the SFU), not the identity itself. One person in the call from two devices, or reconnecting with a new connection id, shares one set of counters, so five connections can't fill the queue. The host keeps these counters for the whole time it hosts, and a member leaving doesn't reset them, unlike the MVP's token bucket (`WatchPartyRuntime.ts:403`).

### Mixed versions

PR #217 can ship before the Full phase, and people keep tabs open across a deploy, so both versions will meet in one call.

Full host, MVP follower:

- The MVP follower ignores `caps`, `hold` and `qrev`, and drops `queue`, `buffering` and any directed message it never asked for. It never sees `queue-nack` or `control-reply`, since those go only to Full clients that sent a request.
- A hold looks to it like the host pausing and resuming, which is the right behaviour. It doesn't report buffering, so the host never waits for it.
- An autoplay advance looks like "Change video": a `state` with a new `videoId` and `gen + 1`.
- It can't add to the queue or ask for control. Nothing in its UI offers either.
- If the host passes control to it, or it wins an election, the queue is gone: its `state` has no `caps` and no `qrev`. The host's "Pass control" menu marks members whose `ack`/`hello` carried no `caps` with "Older version: the queue won't carry over". An election can't avoid them, because it has to stay deterministic from identities alone.

MVP host, Full follower:

- No `caps` in the host's `state`, so the Full follower hides the queue, "Add to queue" and "Ask for control", and never sends `buffering`, `queue-add` or `control-request`. Captions still work, since they're local.
- When the host changes from a Full client to an MVP client (its first `state` has no `caps`), Full followers clear their queue copy. When a Full client takes over by election, it starts from its own last copy, so the queue survives as long as no MVP client hosts in between.

## Queue

### Model

The host owns the queue: an ordered list of items `{videoId, by, start?}` plus `autoplay` (host toggle, off by default) and `qrev`. Followers hold a copy taken from the last accepted `queue`. The currently playing video is not in the queue. Playing an item removes it.

`qrev` goes up by one on every change. A new host, by handoff or election, continues from its copy's `qrev`. If the next `qrev` would pass `MAX_GEN`, it wraps to `1` and the host sends the full queue at once. Followers only compare for equality, so wrapping is harmless. `0` is kept for a queue that never changed: such a queue is empty, the host sends no `queue` for it, and a follower that sees `qrev: 0` takes the queue as empty without asking.

A `qrev` only means something together with the host that wrote it. After a split election, two hosts can each make one edit from the same copy and reach the same `qrev` with different items. So a follower's copy is tied to `(gen, host)` as well: when either changes, the follower marks its copy stale and replaces it with the next `queue` from the new host, whatever its `qrev`. A host sends a full `queue` right after any `state` whose `(gen, host)` differs from the last `queue` it sent: its first `state` as host (handoff, election, winning a conflict) and every video change. Otherwise each video change would leave every copy stale until the next `hello`. A follower waits 1 s after it notices a stale copy before it sends `hello`, since the `queue` normally arrives right behind the `state`.

### Adding

The add field is the MVP's change-video form (`WatchPartyChangeVideoForm.tsx`) with `parseYouTubeLink`. The host gets "Play now" and "Add to queue". A follower gets "Add to queue" only, and only while the host's `caps` include `queue` and the follower is a member (`synced` or `detached`). A `pending` viewer joins first.

The host accepts a `queue-add` when all of these hold, and otherwise sends `queue-nack`:

- the sender is a present `user_` member of this `sid` (silently dropped otherwise, no nack),
- the `videoId` and `start` pass the field rules (silently dropped otherwise),
- the queue has fewer than `MAX_QUEUE_ITEMS` items (`full`),
- the `videoId` isn't already queued or playing (`duplicate`),
- the sender's user id has fewer than `MAX_QUEUE_ITEMS_PER_SENDER` items queued, counted by `by` (`limit`),
- the last accepted add from that user id was at least `QUEUE_ADD_MIN_MS` ago (`rate`).

The host's own adds go through the same checks except the per-sender ones.

There is no positive acknowledgement. An add the host accepted but hadn't broadcast yet (the `QUEUE_SEND_MIN_MS` window) is lost if the host drops out in those 250 ms. The adder's form keeps the link until the item shows up in a `queue` or a nack arrives, and offers it again when the host changes, so the person can resend it. The `duplicate` rule makes a resend safe.

### Host edits

Each row has "Play now", "Move up", "Move down" and "Remove" for the host. "Play now" is the MVP's change video (`gen + 1`) plus removing the item. There is no drag and drop: buttons work with a keyboard and on touch without extra code. Followers see the list with no controls. They can't remove their own items in this phase; that needs a second follower-to-host message and a reason to want it.

### Sending

The host broadcasts `queue` after every change, at most once per `QUEUE_SEND_MIN_MS`, and right after its directed `state` in a `hello` reply, directed to the same person. LiveKit orders messages from one sender, so a follower always gets the `state` (with the new `gen`) before the `queue` that needs it. Heartbeats carry only `qrev`. A follower whose `qrev` differs from the host's sends `hello`, at most once per `QUEUE_RESYNC_MIN_MS`, and the host's MVP `hello` limit (`HELLO_REPLY_MIN_MS`) caps the cost on its side.

On a handoff, the old host sends `queue` before `host`, so the new host has the latest copy. A `queue` with the old `gen` that arrives after the `host` message is dropped by the `gen` rule. The new host then sends its own `queue` after its first `state` (see "Model").

### Autoplay

The host's client decides that a video ended when:

- its player reports `ENDED`, or
- no player is mounted (panel closed, page hidden) and the extrapolated position passes a fixed duration the player reported for this video. "Fixed" means two readings at least `HOST_POLL_MS` apart gave the same value above zero. The IFrame API returns 0 before the metadata loads and, for a live stream, the time since the stream began, which grows, so neither counts and a live stream never ends this way.

If `autoplay` is on and the queue isn't empty, it waits `AUTOPLAY_DELAY_MS`, then advances. "Play now" in the MVP cues the new video paused (`changeVideo`, `WatchPartySync.ts:77-80`), so the advance is a video change with `playing: true` instead: the host loads the item with `loadVideo`, sets the timeline to `{videoId, playing: true, position: start}` and broadcasts. Followers that are `synced` load and play it, as they do for any playing `state` with a new `videoId`.

- The advance is a scripted start, so it only runs while the host's player is at least half visible (see "Mobile DM and group call sheet"). With no player mounted, the host's own client plays nothing, and the timeline still advances, as the MVP host does with no player.
- If the host's player fires `onAutoplayBlocked` for the advance (ignored for hosts in the MVP, `WatchPartyRuntime.ts:242-246`), the host sets the timeline back to paused at `start`, broadcasts, and the panel shows "Play" for the host to tap. The item is already out of the queue; it is the current video now.
- When a host's player attaches while the timeline is playing (the panel mounts again), the runtime seeks it to the expected position and plays, the way a follower tick would. The MVP only runs the follower tick on attach (`WatchPartyRuntime.ts:197-208`).
- If the host pauses, seeks or changes the video during the wait, the advance is cancelled.

With autoplay off, or an empty queue, the session stays paused at the end, as in the MVP, and the host gets a "Play next" button when the queue has items.

Followers whose player reaches `ENDED` near the end already do nothing: the follower loop treats `ENDED` within 1 s of the duration as at the end (`WatchPartySync.ts:202`). The Full phase keeps that.

### Thumbnails

`https://i.ytimg.com` is already in `img-src` for the chat embeds (`fluxer_app_proxy/src/csp.rs:107`, `fluxer_desktop/src/main/LocalAppCSP.ts:15`), so the rows show `https://i.ytimg.com/vi/<id>/mqdefault.jpg` at 64x36 with an empty `alt`. That request goes to Google, so the thumbnails appear only after the local user agreed to the consent step. Before that a row shows the video id. No titles: titles need the Data API (a key) or oEmbed (a new `connect-src` entry), and the issue doesn't need them. Each row links the id to `https://www.youtube.com/watch?v=<id>` through the app's normal external link handling.

## Ask for control

### Requester

A member (`synced` or `detached`) sees "Ask for control" while the host's `caps` include `control`. Pressing it sends `control-request` and turns the button into a disabled "Asked". It goes back when:

- a `control-reply` arrives (`declined`: "<host> said no"; `expired`: "No answer from <host>"; `busy`: "<host> has too many requests"),
- the host changes (to us: we're host now; to someone else: the request is gone),
- `CONTROL_REQUEST_TTL_MS + 5000` passes with nothing, which covers a host that left without replying.

After that the button stays disabled for `CONTROL_REQUEST_COOLDOWN_MS`, the same cooldown the host enforces, so the UI doesn't offer a press the host will ignore.

### Host

The host accepts a `control-request` when the sender is a present member, isn't the host, the `sid` and `gen` match, and the sender has no open request and is out of cooldown. Anything else is dropped. When `MAX_OPEN_CONTROL_REQUESTS` are already open, it replies `busy`.

Open requests show as rows below the player, never over it: "<name> asks for control", "Accept", "Decline". Each row expires after `CONTROL_REQUEST_TTL_MS` and replies `expired`. The rows live in the panel's `role="status"` region so a screen reader announces them. A new row never takes focus. If a row's button has focus when the row goes away (expiry, the requester leaving), focus moves to the panel's status region instead of falling to the page.

The 30 s expiry is a time limit, so WCAG 2.2.1 applies. We keep it: nothing the host started is lost when a row expires, the requester can ask again after the cooldown, and a request between two people in a live call is the real-time case the criterion exempts. What we don't do is let it move focus or interrupt the host. When no panel is mounted, `WatchPartyCompactPrompt` shows the newest request with the same two buttons, so a host in the compact view can still answer.

- Accept: the MVP's pass control to that member (`host` message, `gen + 1`). All other open requests are dropped without replies; their requesters see the host change.
- Decline: `control-reply` with `declined`, and the cooldown starts.
- The requester leaves: the row goes away, nothing is sent, and the cooldown starts, so a reconnect under a new connection id can't bring a new prompt straight back.
- The host's own `gen` goes up while it stays host (a video change): open requests stay open, and replies carry the new `gen`.

Requests and cooldowns live only in the host's memory. A new host starts with none.

## Buffering hold

### Follower side

A Full follower reports only while it is `synced`, its page is visible, its player is mounted and the host's `caps` include `hold`.

- `waiting: true` when its player has been `BUFFERING` for `BUFFER_REPORT_DELAY_MS` without a break while the timeline is playing. A one-frame stall never reaches anyone.
- During a hold the follower pauses its player at the hold position. The MVP follower loop can't do this for the player that caused the hold: its tick returns early while the player is `BUFFERING` (`WatchPartySync.ts:181-184`), and when the stall clears, the player goes to `PLAYING`, which `onPlayerState` reads as a user play against a paused timeline and detaches (`WatchPartySync.ts:259-260`). So a `state` with `hold: true` gets its own path: the follower calls `pause()` and `seekTo(P)` right away, even while `BUFFERING`, inside the echo window. Until the hold ends, a `PLAYING` event is not a detach. The follower pauses again, and only a user pause or seek away from `P` counts as detaching. A paused player keeps buffering.
- It sends `waiting: false` once the player isn't `BUFFERING` and `getVideoLoadedFraction() * getDuration() - getCurrentTime() >= HOLD_READY_AHEAD_S`, or the fraction is 1. This is a heuristic, not a measurement of 3 s of contiguous buffer: the API reports one fraction, not buffered ranges, so after a seek it can overstate what's ahead. `HOLD_MIN_MS` and the per-member limits cover a follower that stalls again right after. A duration of 0 means the metadata isn't loaded yet, so the follower isn't ready. For a live stream (duration that keeps growing, see "Autoplay") the fraction says nothing, so no longer `BUFFERING` for `BUFFER_REPORT_DELAY_MS` is the check.
- It sends `waiting: false` when it detaches, goes `pending`, hides the page or unmounts the panel while it reported `true`.
- One report per transition. It never repeats `true` on its own. The host's state tells it whether a hold is on.

`getVideoLoadedFraction` is in the IFrame API reference. The adapter and the `WatchPartyPlayer` interface get it.

### Host side

The host keeps `waiting: Map<identity, since>` from accepted `buffering` messages, plus itself when its own player has been `BUFFERING` for `BUFFER_REPORT_DELAY_MS`. A report counts when the sender is a present member, not in `excluded`, the `sid` and `gen` match, and `waiting: true` passes `BUFFER_REPORT_MIN_MS`. A `gen` change (a video change) clears `waiting`, because everyone reports again for the new video.

Reports are claims a client can't prove, so the host bounds how long one stays live. When a hold ends for any reason, `waiting` is cleared. After a cancel (the hold ends paused), every reporter, the host's own included, forgets its open report, so a stall that goes on is reported again once the timeline plays. After a resume nobody is still waiting, and after a timeout those left out are in `excluded` and keep their report, which shows them the "left out" notice. An entry that couldn't start a hold (cooldown, the per-minute cap, the toggle off) expires after `HOLD_MAX_MS`. Nobody who sent one `waiting: true` and never `false` can sit in the map and trigger a hold later, when they come out of `excluded` or the cooldown ends.

A hold starts when all of these hold:

- the timeline is playing and no hold is on,
- `waiting` has at least one entry,
- the host's "Wait for everyone" toggle is on (on by default),
- at least `HOLD_COOLDOWN_MS` since the last hold ended,
- fewer than `MAX_HOLDS_PER_MINUTE` holds started in the last 60 s.

Starting: the hold position `P` is the host player's `getCurrentTime()` when a player is mounted, and the extrapolated timeline otherwise. The host pauses its own player (a runtime command inside the echo window, not a user pause), sets the timeline to `{playing: false, position: P}` with `hold: true`, and broadcasts `state` at once. Each waiting member gets one hold counted against `HOLD_REPEAT_LIMIT`.

The hold ends at the first of:

- `waiting` is empty and the hold has lasted `HOLD_MIN_MS`. Resume.
- `HOLD_MAX_MS` since the start. Resume. Everyone still in `waiting` goes into `excluded` for `HOLD_EXCLUDE_MS`.
- The host presses "Continue without them" in the panel. Same as the timeout.
- The host presses play in the YouTube controls. Same as the timeout.
- The host pauses, seeks or changes video. The hold ends with the user's action as the new timeline, `paused` or at the new position, and nothing resumes. A seek of less than `HOST_JUMP_THRESHOLD_S` in the YouTube controls isn't seen by the host loop, so the resume goes back to `P`. That is the same threshold as everywhere else in the host loop.
- The host role moves (handoff, election, takeover). The new host starts with no hold and an empty `waiting`, and in the election case paused, as in the MVP.

A waiting member that leaves the call drops out of `waiting`. If that empties it, the hold ends as above.

Resume: the host seeks its own player to `P`, plays, sets the timeline to `{playing: true, position: P}` anchored now with `hold: false`, and broadcasts. Every follower is paused at `P` and starts from there, so they start together within one delivery delay. A member that reaches `HOLD_REPEAT_LIMIT` holds in 60 s also goes into `excluded`, so one slow connection can't keep pausing the room. Excluded members keep watching and catch up with the normal follower loop.

### Anti-oscillation, in one place

1. Reports wait `BUFFER_REPORT_DELAY_MS`, so short stalls never cause a hold.
2. A follower counts as ready only with `HOLD_READY_AHEAD_S` buffered, so it doesn't stall again the moment play resumes.
3. A hold lasts at least `HOLD_MIN_MS`, so a flapping report can't produce a pause-play blip.
4. `HOLD_COOLDOWN_MS` between holds and `MAX_HOLDS_PER_MINUTE` overall bound pauses to at most 3 in a minute and 30 s of holding.
5. Per member, `HOLD_REPEAT_LIMIT` and timeouts lead to `HOLD_EXCLUDE_MS` out.
6. The host can always end a hold by hand and can turn holds off.

### Host loop changes

The host loop's intended state becomes `hold ? paused : timeline.playing`. During a hold, a paused sample matches the intent and is neither broadcast nor treated as a user pause. A `PLAYING` sample outside the echo window is the host pressing play: end the hold. MVP step 3 (`BUFFERING` freezes the sample) stays. The host's own stall now feeds `waiting` as well.

### UI

While `hold` is true, every Full client shows "Waiting for <names>" in the panel's status region, with names from the `buffering` messages it saw, or "Waiting for someone to catch up" if it saw none. The host also gets "Continue without them". Excluded members see "Continuing without you while your video loads".

## Captions

A "Captions" toggle next to the ducking toggle, per person, persisted in `WatchPartyPrefs` (off by default). Nothing is sent.

The IFrame API reference documents only the `cc_load_policy` and `cc_lang_pref` player parameters, which apply when the player is created. Turning captions on and off on a live player needs the module calls the player object exposes without documenting them:

- on: `player.loadModule('captions')`, then `player.setOption('captions', 'track', {languageCode})`, with `languageCode` the primary subtag of the app locale (`pt` for `pt-BR`). If the video has no track in that language, YouTube keeps its default.
- off: `player.unloadModule('captions')`.

The adapter checks `typeof player.loadModule === 'function'` and friends, and wraps each call in `try`. When the calls are missing, the toggle still sets `cc_load_policy: 1` and `cc_lang_pref` for the next player the panel creates, and says "Applies when the player opens again". Player parameters only apply in `YouTubePlayerAdapter.create` (`YouTubePlayerAdapter.ts:47-60`). A video change reuses the player through `loadVideoById`/`cueVideoById` (`:124-130`), which takes no parameters, so "the next video" would be wrong. We don't recreate the player to apply them, since that drops the user's place and volume. The adapter also forwards `onApiChange`, which fires when the captions module loads for a new video. `WatchPartyCaptions` decides to re-apply the preference on that event and after each load or cue, and never on a timer. So if someone uses the CC button in the YouTube controls, we don't fight them until the next video.

This doesn't touch the player's UI or its CC button. It's a YouTube feature turned on through the player.

## Mobile DM and group call sheet

The MVP gap: on mobile, a DM or group call shows `DirectCallLobbyBottomSheet` with a `CompactVoiceCallView` that gets no `onFullscreenRequest` (`fluxer_app/src/features/voice/components/bottomsheets/DirectCallLobbyBottomSheet.tsx:301-308`). Nobody on that layout can see the player.

Options:

1. Pass `handleOpenVoiceCallFullscreenView` into the sheet. `DMChannelView.tsx` has it (`:155`), but `MobileBottomNav.tsx` renders the same sheet (`:162-168`) on screens that have no DM view and no fullscreen view state, so it would also need to navigate to the DM first. That's three upstream files (the two callers and the sheet, to pass the prop through) and new navigation logic in one of them.
2. Render the panel inside the sheet. One upstream file, one import and one element.

I picked 2. Both callers render the same sheet component, so one edit covers both. The change, in `DirectCallLobbyBottomSheet.tsx`:

- the import with the other `@app/features` imports (Biome sorts `@app/features/tetatet/...` before `@app/features/ui/bottom_sheet/BottomSheet` at `:13`),
- `<WatchPartyPanel channel={channel} layout="sheet" />` just before the in-call preview block at `:301`.

Why it holds up:

- The panel renders nothing unless the runtime's session belongs to this device's room for `channel`, so it needs no condition at the call site.
- `Sheet.Root` unmounts its content when it closes (`fluxer_app/src/features/ui/sheet/Sheet.tsx:293`). The panel unmounts, the runtime destroys the player and keeps the session, as for any panel unmount. So a closed sheet never holds a hidden player.
- The sheet content scrolls (`.contentInner`, `fluxer_app/src/features/ui/sheet/Sheet.module.css:207-213`), and the lowest snap point is 35% of the screen, so the player can be scrolled out of view inside an open sheet. The panel gets an `IntersectionObserver` on the player box. Below half visible for 2 s counts as a hidden page (see "Hidden page"): the local player pauses, and resyncs when it's back. This applies to every layout, including the call view, which can also scroll the panel away. The 2 s grace is only for a player that is already playing, so a quick scroll doesn't pause it. Starting playback is stricter: YouTube's Required Minimum Functionality allows automatic playback only once the player is more than half visible. So no scripted start (the follower loop's `play()` or `loadVideo`, an autoplay advance, a hold resume) runs while the box is below half visible. The follower catches up when it's back in view. A "Join" or "Play" tap is the user's own start.
- `layout="sheet"` drops the 60%-of-main-content cap and the side-by-side arrangement (see "Call view layout" under "Full phase: where the build differs") that only makes sense in `VoiceCallView`, keeps the 200x200 minimum and caps the queue list at five rows with its own scroll.
- With the panel mounted, the compact prompt in the sheet's own compact view hides itself, as it already does when a panel is mounted (`resolveCompactPromptState`, `WatchPartyCallView.ts:30`).

One player at a time: the runtime keeps a stack of mounted panels, and only the newest owns the player. Ownership is decided before any iframe exists: a panel asks the runtime for the player when it mounts, and only the owner runs the effect that calls `YouTubePlayerAdapter.create` (`WatchPartyPanel.tsx:61-95`, which today runs in every mounted panel). An older one shows "Playing in another view" and a "Watch here" button that moves the player to it (destroy, then create in the new box). When the owner unmounts, the next panel down the stack becomes the owner and creates its player. In today's layouts two panels shouldn't mount together (`DMChannelView.tsx:293` returns the call view without the sheet). Today's `registerPanel` (`WatchPartyRuntime.ts:248-269`) only remembers the last element and a count, so the stack is new code in the runtime.

The sheet stays mounted for its close animation (`Sheet.tsx:666-676`, `SHEET_ANIMATION_MS + 80`, 300 ms) and the player with it. It is still on screen and moving away, which is not a hidden player.

The guild voice sheet on mobile (`VoiceLobbyBottomSheet`) isn't touched. Its compact view gets the fullscreen callback, so the MVP's prompt already works there.

## Full phase: UI summary

All in our files unless noted:

- `WatchPartyPanel`: queue section under the controls, "Ask for control", request rows (host), hold status and "Continue without them" (host), "Wait for everyone" toggle (host), "Autoplay next" toggle (host), "Captions" toggle, `layout` prop, the intersection check, the player stack.
- `WatchPartyChangeVideoForm`: "Play now" and "Add to queue" for the host, "Add to queue" for followers, nack messages.
- `WatchPartyCompactPrompt`: the newest control request when no panel is mounted.
- `WatchPartyPrefs`: `captions`.
- `YouTubePlayerAdapter`, `WatchPartyPlayer`: `getVideoLoadedFraction`, captions calls, `onApiChange`, `cc_load_policy`/`cc_lang_pref` at creation.
- Upstream: `DirectCallLobbyBottomSheet.tsx` (above) and the 34 catalogs.

Every element gets `data-flx` with the writer run on our folder, as in the MVP. No native `title` attributes.

Queue rows: "Move up" and "Move down" keep focus on the same button of the moved row, and the status region announces the new place ("Moved to 3 of 7"). At the top or bottom, the button that can't act is disabled rather than removed, so focus doesn't jump. Removing a row moves focus to the next row, or to the add field when the list is empty. Scrolling the panel into view (`WatchPartyRuntime.ts:297`) uses `behavior: 'auto'` under `prefers-reduced-motion: reduce`.

### Strings

About 30 new msgids (queue rows and buttons, the four nack reasons, the request rows and the three reply texts, the hold texts, the three toggles, "Playing in another view", "Watch here", the older-version note, "Applies when the player opens again", the host's "Play" after blocked autoplay, "Moved to {position} of {count}"). Portuguese in `pt-BR`, the English source in the other 33 catalogs, `lingui compile --strict` must pass, the same steps as "Strings". The catalog row in `tetatet/PATCHES.md` already covers the files.

## Full phase: tests

Vitest, `node` environment, fake clock and fake player as in the MVP.

- `WatchPartyProtocol.test.ts`: round trips for `queue`, `queue-add`, `queue-nack`, `control-request`, `control-reply`, `buffering`, and the new `state`/`hello`/`ack` fields. Rejection: queue over 50, duplicate ids, bad `by`, fractional or negative `start`, unknown `reason`, `caps` over 8 or with a bad string, non-boolean `hold`. Unknown `caps` strings are dropped from the result, not the message. Size: the worst-case `queue` (3,709 bytes) and the 64-member `state` with Full fields and 27-character connection ids (3,880 bytes) encode under `MAX_PAYLOAD_BYTES`; an oversized `state` drops `caps` and `qrev` before sending, then isn't sent. `hold` absent unless `true`. `queue`, `queue-nack` and `control-reply` from a non-host sender are dropped.
- Mixed versions: a frozen copy of the MVP decoder from e2771310d in a test fixture. Every Full message either decodes there to the same MVP meaning (`state`, `host`, `hello`, `ack` with extra fields) or is rejected with `type`. A Full session fed MVP-shaped `state` (no `caps`) hides the queue, sends no `buffering`, `queue-add` or `control-request`, and clears its queue copy on an MVP host.
- `WatchPartyQueue.test.ts`: each add rule and its nack, the host bypass, move, remove, play now, `qrev` steps and wrap, coalescing within `QUEUE_SEND_MIN_MS`, stale `qrev` sends a rate-limited `hello`, handoff sends `queue` before `host`, an election keeps the copy, a new host sends `queue` after its first `state`, a follower replaces a copy with equal `qrev` from a different `(gen, host)` (the split-election case), per-user limits shared by two identities of one user and kept across a reconnect, autoplay on `ENDED` after `AUTOPLAY_DELAY_MS` as a playing `state`, autoplay with no player via a fixed duration, duration 0 and a growing (live) duration never end, the advance waits while the player is under half visible, blocked autoplay for the host goes back to paused, the advance cancelled by a pause or seek, autoplay off stays paused.
- `WatchPartyControlRequests.test.ts`: eligibility (non-member, pending, host, absent), one open per sender, `busy` past 4, expiry at 30 s with `expired`, decline and cooldown, accept produces a `host` message and drops the rest, requester leaves, host `gen` bump keeps requests, requester-side timeout and cooldown, host change clears the requester state.
- `WatchPartyHold.test.ts`: report delay, ready check with loaded fraction and the live case, start conditions one by one, `P` from the player and from the timeline, `HOLD_MIN_MS`, timeout at 10 s and exclusion for 60 s, "Continue without them", host play, pause, seek and video change during a hold, a waiter leaving, election and handoff clear the hold, the cooldown, the per-minute cap, `HOLD_REPEAT_LIMIT`, the host's own stall, toggle off, `gen` change clears `waiting`, hold end clears `waiting`, an unused report expires after `HOLD_MAX_MS`, a single `waiting: true` with no `false` can't start a hold after exclusion ends, every heartbeat and `hello` reply during a hold carries `hold: true`, a follower that is `BUFFERING` when the hold arrives pauses and doesn't detach when its player goes to `PLAYING`, duration 0 isn't ready. Plus an oscillation test: a player that stalls every 2 s for two minutes produces at most 3 holds a minute and never two within 5 s.
- `WatchPartySync.test.ts`: the host loop doesn't broadcast the hold pause, treats `PLAYING` during a hold as continue, and follower reports stop on detach, hide and unmount.
- `WatchPartyCaptions.test.ts`: apply on toggle, on `onApiChange` and after load or cue, not on ticks; missing module API falls back to player parameters at the next player creation, not at a video change.
- `WatchPartyCallView.test.ts`: the player stack (ownership before creation, newest owns, "Watch here" moves it, unmount hands it back) and the intersection rule: pause after 2 s under half visible, no scripted start while under half visible.

Browser checks with the external Playwright script, on UAT, two users (three for the queue):

- Queue: a follower adds two links, the host reorders and removes one, autoplay advances on both clients; a follower's 11th add shows the limit text; thumbnails load after consent and not before.
- Ask for control: request, decline, cooldown, request again, accept; let one expire.
- Hold: throttle one context with CDP `Network.emulateNetworkConditions` and confirm everyone pauses, resumes together, and that the hold ends at 10 s when throttling stays on. "Together" is the skew between the two players' `getCurrentTime()` read 2 s after the resume `state`, under 0.35 s with throttling turned off before the resume. That measures the resume, not a promise of the controller, which only corrects playing drift above `PLAYING_DRIFT_S`.
- Captions: on and off on a video that has a track, then a new video.
- Mobile: an iPhone viewport in a DM call, open the sheet, start a session, the player shows in the sheet, closing the sheet destroys the player, scrolling it away pauses it.
- Mixed versions: open a tab on UAT before the Full deploy and keep it through the deploy, then run start, play, pause and pass control between the old tab and a new one in both host directions.
- Network capture and console: no new CSP violations, no request to hosts outside the MVP list plus `i.ytimg.com`.

## Full phase: upstream files touched

| File | Change |
|---|---|
| `fluxer_app/src/features/voice/components/bottomsheets/DirectCallLobbyBottomSheet.tsx` | Import and render `WatchPartyPanel` before the in-call preview (`:301`) |
| `fluxer_app/src/features/i18n/locales/*/messages.po` (34 files) | The new msgids, already listed |
| `tetatet/PATCHES.md` | One new row for the sheet |

No CSP change: `i.ytimg.com` is already allowed. `DMChannelView.tsx` and `MobileBottomNav.tsx` are not touched.

## Full phase: risks

- **Undocumented captions calls.** `loadModule`, `unloadModule` and `setOption` aren't in the IFrame API reference and could go away. The adapter feature-checks them and falls back to the documented player parameters on the next video. Policy-wise this only turns on YouTube's own captions.
- **Ads and holds.** The API doesn't say what state the player reports during an ad. If an ad reads as `BUFFERING`, a follower in an ad holds everyone for up to 10 s and is then left out for 60 s. Check it in the browser test. If ads do look like buffering, a possible follow-up is to require the stall to start while `getCurrentTime()` is moving. The documented player states don't identify ads, so whether that tells them apart is something the browser test has to show.
- **Trust.** Any member can fill their 10 queue slots, request control every 30 s, or report buffering falsely. The bounds keep that to 10 items, one prompt per 30 s per person, and about 10 s of holding per member per 70 s, with the session-wide cap of 3 holds a minute and the host's toggle as the way out. Same trust model as the MVP, where any member can take over.
- **Payload headroom.** With real connection ids a Full `state` peaks at 3,880 bytes. With the 30-character ids the MVP's validation allows it is 4,075, 21 bytes under the limit, and the send-side check drops `caps` and `qrev` first. If the identity format grows, `members` will need a smaller wire form (user id plus connection index) before anything else is added to `state`.
- **Queue loss.** An MVP host, by handoff or election, drops the queue. Fine while both versions are around for a short time after the deploy; the "Older version" note in "Pass control" is the only warning.
- **Sheet height.** On a small phone at the 35% snap point, the sheet shows the top of the panel and the user has to drag it up to see the player. The intersection pause keeps us within III.I.9, but the first impression is a paused player. If testing shows it confuses people, open the sheet at a higher snap when a session starts, which would mean a second change to the sheet.
- **Hold precision.** Followers resume on receipt of the `state`, so they start within one delivery delay of each other, as everywhere else in the design. A slow follower may still need one corrective seek after the resume.

## Full phase: where the build differs

What the code does where this design was silent or said something else:

- **Size figures.** The measured Full `state` is 3,880 bytes with real connection ids and 4,075 with 30-character ones. The earlier 3,893 and 4,088 counted `"hold":false`. A test pins 3,880.
- **`qrev` 0.** The wrap goes to `1`, so `0` always means a queue that never changed. A host with `qrev: 0` sends no `queue` at all, which keeps a session that never uses the queue at the MVP's message count, and a follower that sees `qrev: 0` clears its copy without asking.
- **Queue after every `(gen, host)` change.** Since a copy is tied to `(gen, host)`, the host sends `queue` after every video change too, not only after its first `state` as host. A follower that sees a stale copy waits 1 s before its `hello`. The queue in a `hello` reply is directed, like the `state` before it.
- **`host` carries nothing new.** The decoder reads `caps`, `hold` and `qrev` only on `state`. A handoff ends any hold, and the new host sends its own `state` and `queue` right away.
- **The host's own stall** is broadcast as a `buffering` message too, so followers can name the host in "Waiting for ...".
- **`busy`** also starts that user's cooldown on the host, so a flood past four open requests stays bounded.
- **A late hold pause.** On a slow network the follower's own hold pause can land after the hold ended, when the timeline plays again. The follower loop remembers where it paused for the hold until the player plays, and a `PAUSED` at that spot is taken as its own pause and starts a catch-up, not a detach. Found on UAT with a throttled follower that hit the 10 s limit.
- **Excluded notice.** Nothing tells a follower it was left out. It shows "Continuing without you while your video loads" when its own `waiting: true` is more than 2 s old, the timeline plays and no hold is on.
- **Captions.** The player parameters (`cc_load_policy: 1`, `cc_lang_pref`) go on every new player while captions are on, not only when the module calls are missing. Turning captions off calls `unloadModule` only at the toggle; on a new video with captions off we leave YouTube's own default alone. "Applies when the player opens again" shows when `setCaptions` reports that the module calls are missing.
- **"Wait for everyone"** is a per-person setting in `WatchPartyPrefs`, so a host's choice sticks between sessions. "Autoplay next" is queue state and travels in `queue`, off for every new session.
- **Blocked host start outside an advance.** When the host's panel opens while the timeline plays, the runtime seeks and plays its player. If the browser blocks that, the timeline keeps playing for everyone, the host gets the "Play" button, and the host loop doesn't sample until the player plays, so the stopped player isn't broadcast as a pause.
- **Under half visible.** While the host's player is below half visible it counts as no player at once (no sampling, the timeline is the clock), and it pauses after the 2 s grace. Followers skip their ticks while below half visible, so nothing scripted starts.
- **The sheet and `openCallView`.** The panel in the sheet registers the channel's call view like `VoiceCallView` does, so starting a session from a DM call on mobile waits for the panel in the sheet instead of showing the "Open the call view to watch." toast.
- **Queue rows.** "Move up" and "Move down" at the ends use `aria-disabled` instead of `disabled`, since a focused button that becomes disabled loses focus. After a move, focus is put back on the same button of the moved row, because React may move that row's DOM node. Removing a row focuses the next row, or the "Change video"/"Add to queue" button when the list is empty, since the link field may be closed. Thumbnails load with `referrerPolicy="no-referrer"`.
- **The form.** The host's "Change video" opens the field with "Add to queue" and "Play now". A follower's "Add to queue" opens the same field with that one button.
- **Call view layout.** The Full controls didn't fit under the player: at 1280x720 the player shrank to its 200px minimum and the controls got about 60px. The call view's main content is a size container (`container-type: size`, `VoiceCallView.module.css:1265`), so the panel sizes itself from that space with `cqw` and `cqh`, with no upstream change. The cap stays at 60% of the main content (now `60cqh`), and the tiles keep the rest. When the main content is at least 44rem wide, the player sits on the left (16:9, at most `100cqw - 20.75rem` wide and the cap high) and the controls take a 20rem column on the right. The grid row is as tall as the taller of the two, and as a flexible row (`minmax(0, 1fr)`) it stops at the panel's height cap, so a column longer than that scrolls on its own instead of making the panel taller, and a column taller than a narrow player still gets the room up to the cap. The column used to have size containment, which tied it to the player's height. From 68rem (room for the 200px-tall player beside 45rem), the column is 45rem wide and split in two: the queue on the right in 24rem, where each row (thumbnail, link, four buttons) stays on one line, and the host controls and settings on the left. A UAT run at 1280x720 (full call view) showed the 20rem column cut off the request row, two of three queue rows and a toggle; with the split column the player, hold notice, request row, three queue rows and every toggle fit together without scrolling, at 1280x720 and 1920x1080. Below 44rem the panel stacks as before, with the player held to `max(200px, 60cqh - 8rem) * 16 / 9` wide so the controls keep about 7rem. When the 200px player minimum and that reserve don't fit in 60% (a short window), the cap grows to `200px + 8rem` (never past the whole main content) and the tiles give up the difference, so the player minimum never eats the controls' room. On a call area under about 328px the panel takes all of it and the part beside or under the player scrolls; YouTube's 200px minimum takes priority over the tiles there. In both arrangements the status region (hold progress, "Continue without them", requests for control and the replies) sits outside the scrolling part, so a host sees it without scrolling. It scrolls on its own only when it has more rows than the whole column holds (up to four requests plus a hold notice): in the wide layouts it keeps its full height and the part below it gives way first (a flex-shrink of 0.01 against 1), and in the stacked one it gets whatever is left after 2.5rem for the controls. The player never scrolls, so the half-visible rule can't pause it. The sheet layout is unchanged.
- **Starting from the sheet.** In `DirectCallLobbyBottomSheet` the in-call preview is a `CompactVoiceCallView` with no height: its root has `container-type: size` (`CompactVoiceCallView.module.css:57`), so its content doesn't size it, and on mobile it gets neither `fillHeight` nor a resizable height (`CompactVoiceCallViewInner.tsx:95`). `.callPreview` has no height and hides overflow (`DirectCallLobbyBottomSheet.module.css:31-35`), so the preview is 0px tall and the absolutely placed control bar, with the "Watch together" button, can't be reached. That is upstream's own layout; the sheet's mute, deafen and camera buttons live elsewhere, so upstream loses nothing visible. Rather than give the preview a height (another upstream edit that changes upstream's sheet), the panel with `layout="sheet"` shows its own "Watch together" button when this device is in that call, the room supports it and no session runs (`resolveSheetStartVisible`). It opens the same start modal as the bar button. Once the session starts, the button gives way to the panel. On a phone the "View call" pill can't be hit with a pointer either: the app's native drag region (`app.native-drag-region`) lies over it. That is upstream's layout, present before the sheet opens and in files we don't touch.
- **Checked on UAT.** A two-user Playwright run on UAT (image `preview-watch-party-full-d86b101`) covered the queue and autoplay, captions, the buffering hold and its cap, ask for control, the MVP steps, the phone DM sheet (watching, and starting from the sheet with a real tap) and the layout at 1280x720 and 1920x1080: with three queued videos, a pending request, a hold line and every toggle on screen, all of them and the whole player were visible at once and nothing scrolled. With the "Autoplay next" switch right above the first row's Remove button, that button's tooltip can cover the switch until the pointer moves away.
