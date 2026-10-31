// SPDX-License-Identifier: AGPL-3.0-or-later

import {DESKTOP_FONT_MODULE_NAMES} from '@fluxer/desktop_ipc/src/ModuleContract';

// .github/workflows/desktop.yaml deletes these renderer asset folders before packing (P5 in
// tetatet/docs/updater.md). The shell reports them unavailable, so the renderer never declares
// their @font-face rules and uses the OS fonts for Chinese, Japanese and Korean text instead of
// requesting files that are not there.
export const DROPPED_DESKTOP_MODULES: ReadonlySet<string> = new Set(Object.values(DESKTOP_FONT_MODULE_NAMES));
