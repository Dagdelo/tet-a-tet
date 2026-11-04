# Soundboard and screen share audio recapture

Issue #224, Slice 1. The soundboard plays on its own `AudioContext`, so it stays out of the SoundUtils taps that the voice engine mixes into a screen share. The operating system's loopback capture is a different path. If the screen share captures system audio, a viewer may hear the soundboard twice: once through the call and once through the sharer's captured system audio.

Desktop excludes the app's own audio by process ID (`fluxer_desktop/src/main/NativeAudio.ts:261`, `:405-407`). Chromium plays audio from a separate audio-service process, whose PID may differ from the one the desktop app excludes, so the result is unknown until it is measured. On the web, `getDisplayMedia` with `restrictOwnAudio` and `suppressLocalAudioPlayback` is untested. The event guarantee does not cover this. Design section 4 ("Screen share recapture") has the reasoning.

This table is the manual recapture matrix. The operator fills it in on UAT (plan section 5.3, step 9). Each row is a release gate for turning the flag on by default in Slice 2, not for merging Slice 1 behind the flag.

## How to run a row

1. Turn the flag on for two test users, A and B, through `/admin/limit-config`.
2. A and B join a DM call. A adds a sound and keeps it short and loud.
3. A starts the screen share described in the row, with system audio on.
4. B watches the share with the call audio on.
5. A plays the sound three times, a few seconds apart.
6. B notes whether each play is heard once or twice (a second, slightly delayed copy through the shared audio counts as twice).
7. Fill in the last two columns. A "hears twice" result needs a fix issue or a documented limit. A row that cannot be run is marked `deferred` with the owner's approval and the date. With no approval, the row blocks the default-on change.

## Matrix

| Platform | Setup steps | Viewer hears soundboard twice? | Fix or documented limit | Status |
|---|---|---|---|---|
| Desktop, Windows (WASAPI loopback) | Desktop app, share a screen or window with "Share audio" on | not measured | | open |
| Desktop, macOS (ScreenCaptureKit) | Desktop app, share a screen or window with "Share audio" on | not measured | | open |
| Desktop, Linux (PipeWire) | Desktop app, share a screen or window with "Share audio" on | not measured | | open |
| Web, Chromium, tab picker | Share a browser tab with "Also share tab audio" on, once with the Fluxer tab and once with another tab | not measured | | open |
| Web, Chromium, window picker | Share a window, then repeat with system audio on where the OS offers it | not measured | | open |
| Web, Chromium, screen picker | Share the entire screen with "Also share system audio" on | not measured | | open |
| Web, Firefox, tab picker | Share a browser tab | not measured | | open |
| Web, Firefox, window picker | Share a window | not measured | | open |
| Web, Firefox, screen picker | Share the entire screen | not measured | | open |

Status values: `done`, or `deferred` with the owner's approval and the date (for example `deferred, approved by <owner> on <date>`).
