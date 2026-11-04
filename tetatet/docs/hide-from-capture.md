# Hide tetatet from screen capture

Status: plan. PR title: `feat(desktop): hide tetatet from screen capture`.

A desktop setting, off by default, for people who stream. When it is on, every tetatet window (main window, popouts, splash, future overlays) calls `BrowserWindow.setContentProtection(true)`, so OBS, Discord and browser screen sharing on the same computer do not see it.

## Platform facts

| Platform | What `setContentProtection(true)` does | Toggle shown |
|---|---|---|
| Windows 10 build 19041 (2004) or later, Windows 11 | `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`. The window is left out of WGC, BitBlt and DXGI captures. Needs DWM composition. | Yes |
| Windows below build 19041 | Falls back to `WDA_MONITOR`, so the window captures as a black rectangle | No |
| macOS | `NSWindow.sharingType = none`. ScreenCaptureKit clients (macOS 15 and later, QuickTime, current OBS) ignore it | Yes, with an extra warning. macOS builds are not shipped yet |
| Linux (X11, Wayland) | Nothing. Electron does not document it and no portal option exists | No |

It never stops a phone camera, a capture card on another machine, or code injected into the tetatet process (IOActive showed same-process code can reset the affinity).

## Design

One main-process service, `fluxer_desktop/src/main/tetatet/CaptureProtection.ts`, with no `electron` import so vitest can load it. A window is protected when:

```
pinned(window) || (supported && (preference || holds > 0))
```

- **Preference.** `tetatet_hide_from_capture` in the desktop `settings.json`, read and written through `DesktopConfig.ts`.
- **Holds.** `hold(reason)` returns an idempotent `release()`. Any number of holds can be open. While one is open the preference does not matter, and the UI shows the switch on and disabled.
- **Pins.** `pinWindow(win)` keeps one window protected whatever the preference says. The 2x2 DWM guard window uses it now.
- **One place that applies state.** `attachWindow(win)` runs from `app.on('browser-window-created')` and on a sweep of `BrowserWindow.getAllWindows()` at install, so the splash window (created earlier) is covered too. On attach the service only ever calls `setContentProtection(true)`, never `false`, so the default-off path changes nothing for any window. When the effective state flips, it calls `setContentProtection(active)` on every live, unpinned window. Each call is wrapped in try/catch and logged.

### The DWM guard window

`WindowsScreenCaptureGuard.ts:62-113` creates a 2x2 always-on-top window and sets `setContentProtection(true)` at `:89` so the guard never shows up in the stream. `browser-window-created` fires inside its constructor, before `:89`, so the service sees the guard. Without a pin, turning the setting off during a share would call `setContentProtection(false)` on it. The fix is one call, `pinCaptureProtectedWindow(guardWindow)`, just before `:88`. The guard keeps its own `setContentProtection(true)` call. Turning the setting on cannot hurt the guard, because it already asks for protection.

### Self-share

When protection is active, a tetatet window captured by tetatet's own screen share (WGC window capture) comes out black or blank. We do not lift protection for a self-share. That would leak the window to OBS during the share. Instead:

- `getDesktopSources` (`DisplayMedia.ts:356-374`) drops sources with `isOwnWindow` while protection is active, so the picker does not offer a window that would stream black.
- A full-screen share from tetatet leaves tetatet's windows out, the same as OBS display capture.
- An existing tetatet window share keeps running but turns black when protection is enabled.
- The existing help text covers self-sharing. No new UI is needed. To share tetatet itself, turn the setting off.

## Files

New files (not listed in PATCHES.md):

| Path | Contents |
|---|---|
| `fluxer_desktop/src/main/tetatet/CaptureProtection.ts` | `parseWindowsBuild(release)`, `isCaptureProtectionSupported(platform, build)` (`win32` with build >= 19041, or `darwin`), `class CaptureProtectionService` with `getState`, `setEnabled`, `hold`, `pinWindow`, `attachWindow`, `isActive`. Injected dependencies: `supported`, `platform`, `initialEnabled`, `persist(enabled)`, `listWindows()`, `onChange(state)` |
| `fluxer_desktop/src/main/tetatet/CaptureProtection.test.ts` | Unit tests, see below |
| `fluxer_desktop/src/main/tetatet/CaptureProtectionRuntime.ts` | `installCaptureProtection()` builds the service from `process.platform` and `os.release()`. It computes the build itself, so there is no import cycle with `WindowsScreenCaptureGuard.ts`. It registers `browser-window-created`, sweeps existing windows, registers IPC and broadcasts changes. Also exports `holdCaptureProtection(reason)`, `pinCaptureProtectedWindow(win)` and `isCaptureProtectionActive()`. Before install, the pin applies directly, the hold is remembered, and `isCaptureProtectionActive()` returns `false` |
| `fluxer_desktop/src/common/tetatet/CaptureProtectionTypes.ts` | `CaptureProtectionState {supported, platform, enabled, forced, active}` and `CaptureProtectionApi {getState(), setEnabled(enabled), onChange(cb): () => void}` |
| `fluxer_desktop/src/preload/tetatet/CaptureProtectionPreload.ts` | `captureProtectionApi` over `ipcRenderer` |
| `fluxer_app/src/features/tetatet/capture_protection/CaptureProtectionTypes.ts` | The same two interfaces for the renderer |
| `fluxer_app/src/features/tetatet/capture_protection/HideFromCaptureMessages.ts` | Lingui `msg()` descriptors |
| `fluxer_app/src/features/tetatet/capture_protection/HideFromCaptureView.ts` | Pure `getHideFromCaptureView(state)` returning `{visible, checked, disabled, showMacNote}` |
| `fluxer_app/src/features/tetatet/capture_protection/HideFromCaptureView.test.ts` | Unit tests |
| `fluxer_app/src/features/tetatet/capture_protection/HideFromCaptureSwitch.tsx` | The component. It reuses `Switch` from `@app/features/ui/components/form/FormSwitch` |

IPC channels:

- `tetatet-capture-protection-get` (invoke).
- `tetatet-capture-protection-set` (invoke). Takes a boolean only and rejects anything else. Calls `requirePrivilegedRendererDocumentSender` (`PrivilegedRendererDocuments.ts:42`) so a remote page in a popout cannot turn it off.
- `tetatet-capture-protection-changed`, sent to every live window's `webContents`.

Upstream edits (each one gets a PATCHES.md row):

| File | Change |
|---|---|
| `fluxer_desktop/src/common/DesktopConfig.ts` | Add `tetatet_hide_from_capture?: boolean` to `interface DesktopConfig` (`:25-36`). Add `getTetatetHideFromCapture()` (`config.tetatet_hide_from_capture === true`) and `setTetatetHideFromCapture(enabled)` (set or delete the key, then `saveDesktopConfig()`) after `markMacScreenRecordingRequested` (`:653-659`). `sanitizeDesktopConfig` (`:299-367`) spreads unknown keys, so loading keeps the key |
| `fluxer_desktop/src/common/Types.ts` | `captureProtection: CaptureProtectionApi;` in `ElectronAPI` after `globalShortcuts` (`:373`), plus the type import |
| `fluxer_desktop/src/preload/index.ts` | `captureProtection: captureProtectionApi,` in `const api` (`:406`) after the `globalShortcuts` block (`:732`), plus the import |
| `fluxer_desktop/src/main/index.ts` | A `runStartupPhase('tetatet-capture-protection', installCaptureProtection)` try/catch block after the `ipc-handlers` phase (`:512-516`), before any `createWindow` (`:589`) |
| `fluxer_desktop/src/main/WindowsScreenCaptureGuard.ts` | `pinCaptureProtectedWindow(guardWindow);` before `:88`, plus the import |
| `fluxer_desktop/src/main/DisplayMedia.ts` | At `:374`, `return isCaptureProtectionActive() ? mapped.filter((source) => !source.isOwnWindow) : mapped;`, plus the import |
| `fluxer_app/src/types/electron.d.ts` | `captureProtection?: CaptureProtectionApi;` in `ElectronAPI` after `globalShortcuts?` (`:325`), plus the type import |
| `fluxer_app/src/features/user/components/modals/tabs/appearance_tab/StreamerModeTab.tsx` | Render `<HideFromCaptureSwitch />` after the auto-enable `Switch` (`:55-60`), plus the import. Streamers already look in the "Streaming privacy" section of Settings > Appearance |
| `fluxer_app/src/features/i18n/locales/*/messages.po` (34 files) | The new msgids |

## Settings UI

`HideFromCaptureSwitch` reads `getElectronAPI()?.captureProtection` (`fluxer_app/src/features/ui/utils/NativeUtils.ts:14`). It renders nothing when the API is missing (web, older desktop) or `state.supported` is false (Linux, Windows below 19041). It loads the state on mount, subscribes to `onChange` and unsubscribes on unmount. Its `onChange` calls `setEnabled(value)` and stores the returned state. When `forced` is true the switch shows on and disabled, and the forced line replaces the description.

Strings (`HideFromCaptureMessages.ts`, each `msg()` with a `comment`):

| Key | English (source) | pt-BR |
|---|---|---|
| label | Hide tetatet from screen capture | Ocultar o tetatet da captura de tela |
| description | Best effort. OBS, Discord and browser screen sharing on this computer won't see tetatet windows, and your own screen shares leave them out too. It can't stop a phone camera or every capture tool. | Melhor esforço. OBS, Discord e o compartilhamento de tela do navegador neste computador não veem as janelas do tetatet, e os seus próprios compartilhamentos de tela também as deixam de fora. Não impede uma câmera de celular nem todas as ferramentas de captura. |
| macNote | On macOS 15 and later, apps that use ScreenCaptureKit can still capture tetatet. | No macOS 15 ou mais recente, apps que usam o ScreenCaptureKit ainda conseguem capturar o tetatet. |
| forced | On while another tetatet feature needs it. | Ligado enquanto outro recurso do tetatet precisar. |

On macOS the description is `description` followed by `macNote`.

### i18n (Lingui, 34 locales, `lingui compile --strict`)

1. Write the descriptors, then run `pnpm -C fluxer_app lingui:extract`.
2. Fill `msgstr` for the 4 new msgids in all 34 `fluxer_app/src/features/i18n/locales/*/messages.po`. Use Portuguese in `pt-BR` and the English msgid in the other 33, as the watch party did (see PATCHES.md). An empty `msgstr` fails the strict compile.
3. `git diff --stat -- fluxer_app/src/features/i18n/locales` must show only the new entries. Revert anything else extract touched.
4. `pnpm -C fluxer_app lingui:compile` must pass.

### data-flx

CI runs `pnpm --filter fluxer_app theming:data-flx:check`. Every JSX element in the new component needs a `data-flx` with the prefix `tetatet.capture-protection.` (for example `tetatet.capture-protection.hide-from-capture-switch.switch`). The new `<HideFromCaptureSwitch>` element in `StreamerModeTab.tsx` needs one too. `pnpm --filter fluxer_app theming:data-flx:write` generates them. Rerun `:check` after.

## Tests

`fluxer_desktop/src/main/tetatet/CaptureProtection.test.ts`, with fake windows that record `setContentProtection` calls:

- `parseWindowsBuild('10.0.26200')` is 26200. Garbage gives `null`.
- Support matrix: win32 19040 false, 19041 true, win32 `null` false, darwin true, linux false.
- Default off: attaching windows makes no calls.
- `setEnabled(true)` protects every listed window, persists `true` and emits one change. A window attached afterwards gets `true`.
- `setEnabled(false)` unprotects unpinned windows. A pinned window stays protected.
- `hold` with the preference off protects. A second hold plus one release stays on. The last release turns it off. A double release does nothing. `forced` reflects open holds.
- Unsupported: no calls for preference or holds. Pins still apply.
- Destroyed windows are skipped. A throwing `setContentProtection` is caught and the other windows still get the call.
- `onChange` fires only when the state changes.

`fluxer_app/src/features/tetatet/capture_protection/HideFromCaptureView.test.ts`: hidden when unsupported, checked from `enabled || forced`, disabled when forced, `showMacNote` only on darwin.

Both vitest configs already pick these up. `fluxer_desktop/vitest.config.ts` runs `src/main/tetatet/**/*.test.ts` and `fluxer_app/vitest.config.ts` runs `src/**/*.test.ts`.

## Verify

```bash
cd /home/henrique/Projects/tetatet-hfc
corepack pnpm install --frozen-lockfile
pnpm -C fluxer_desktop test
pnpm -C fluxer_desktop typecheck        # needs tools/ci (Rust) to write src/common/BuildChannel.ts; if that fails, say so in the PR
pnpm -C fluxer_app test
pnpm -C fluxer_app lingui:compile
pnpm -C fluxer_app typecheck            # without Rust 1.98.1, run the codegen steps and typecheck:only (AGENTS.md)
pnpm exec biome ci .
pnpm exec eslint . --max-warnings 0
pnpm --filter fluxer_app theming:data-flx:check
```

## PATCHES.md

Add one row per upstream file in the table above:

- `fluxer_desktop/src/common/DesktopConfig.ts`. Why: the hide-from-capture preference `tetatet_hide_from_capture` and its getter and setter. On sync: re-apply the key and the two functions.
- `fluxer_desktop/src/common/Types.ts`, `fluxer_desktop/src/preload/index.ts`, `fluxer_app/src/types/electron.d.ts`. Why: `captureProtection` on `ElectronAPI`, with the types in the `tetatet/` folders. On sync: re-apply the member and the import.
- `fluxer_desktop/src/main/index.ts`. Why: the `tetatet-capture-protection` startup phase. On sync: keep it after `ipc-handlers` and before the first `createWindow`.
- `fluxer_desktop/src/main/WindowsScreenCaptureGuard.ts`. Why: pins the DWM guard window so turning the setting off never unprotects it. On sync: re-apply before the guard's own `setContentProtection(true)`.
- `fluxer_desktop/src/main/DisplayMedia.ts`. Why: `getDesktopSources` drops tetatet's own windows while protection is active, because they would stream black. On sync: re-apply on the returned list.
- `fluxer_app/src/features/user/components/modals/tabs/appearance_tab/StreamerModeTab.tsx`. Why: renders `HideFromCaptureSwitch`. On sync: re-apply the import and the one element.
- Extend the existing `messages.po` row: the hide-from-capture msgids (`src/features/tetatet/capture_protection/HideFromCaptureMessages.ts`) follow the same rule as the watch party ones.

## Manual test, Windows 11

Use a packaged build or a dev build on Windows 11, and note the build from `winver`. Check one 26100+ build, and 22621 if you have one, for the guard path. Record each result in the PR.

1. Settings > Appearance > Streaming privacy shows the switch, off, with the help text. A Linux build does not show it.
2. OBS window capture of the tetatet main window. Setting off: visible. Setting on: black or empty within a second, without restarting OBS. Setting off again: visible.
3. OBS display capture, setting on: tetatet's area shows what is behind it. Open a popout (the voice debug popout or any `window.open` popout): also hidden. Quit and reopen tetatet: still on, stored in `%APPDATA%\tetatet\settings.json` as `tetatet_hide_from_capture`.
4. Discord screen share of the whole screen, then of the tetatet window, setting on: the viewer does not see tetatet.
5. Chrome `getDisplayMedia` (for example https://webrtc.github.io/samples/src/content/getusermedia/getdisplaymedia/), entire screen and window tabs: tetatet not visible. Note whether the tetatet window appears in Chrome's list.
6. tetatet's own screen share, setting on: the picker lists no tetatet windows, and a whole-screen share shows no tetatet windows to the other call member. Setting off: tetatet windows are back in the picker, after the other windows.
7. Guard window, on a build below 26100 only. Share a monitor from tetatet with the setting on, then turn it off mid-share. The stream keeps updating and no 2x2 dot appears in the corner.
8. Toggle the setting ten times quickly. No crash, the final state matches the switch, and the log shows no unhandled errors.
9. Snipping Tool (Win+Shift+S) and Print Screen with the setting on: tetatet is missing from the shot. This is expected.
10. With the setting off, steps 2 to 5 show tetatet normally.
