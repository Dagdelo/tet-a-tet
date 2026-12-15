import os
import unittest

import check_patches

# Upstream files this stack edits (they exist at the merge-base with upstream and were modified there), kept by hand
# so the check needs no git history. Add a file here and a row to tetatet/PATCHES.md in the same commit.
# fluxer_app/src/features/i18n/locales/*/messages.po (34 files) is represented by two of them.
STACK_UPSTREAM_FILES = [
    ".gitignore",
    "README.md",
    "fluxer_api/src/api/guild/GuildAuditLogEntryMapper.ts",
    "fluxer_app/package.json",
    "fluxer_app/rspack.config.mjs",
    "fluxer_app/src/features/app/components/layout/GlobalOverlays.tsx",
    "fluxer_app/src/features/ui/action_menu/MenuItemSlider.tsx",
    "fluxer_app/src/features/ui/action_menu/items/VoiceParticipantMenuData.tsx",
    "fluxer_app/src/features/ui/action_menu/items/VoiceParticipantMenuItems.tsx",
    "fluxer_app/src/features/ui/menu_bottom_sheet/MenuBottomSheet.tsx",
    "fluxer_app/src/features/user/components/modals/tabs/UserVoiceTab.tsx",
    "fluxer_app/src/features/user/components/modals/tabs/appearance_tab/StreamerModeTab.tsx",
    "fluxer_app/src/features/user/components/popouts/UserProfilePopout.tsx",
    "fluxer_app/src/features/voice/components/EntranceSoundTrimmerModal.tsx",
    "fluxer_app/src/features/voice/components/VoiceCallView.tsx",
    "fluxer_app/src/features/voice/components/VoiceParticipantAvatarList.tsx",
    "fluxer_app/src/features/voice/components/VoiceParticipantDisplayState.ts",
    "fluxer_app/src/features/voice/components/compact_voice_call_view/CompactVoiceCallViewInner.tsx",
    "fluxer_app/src/features/voice/components/modals/ScreenSharePickerModal.tsx",
    "fluxer_app/src/features/voice/components/modals/screen_share_picker_modal/DesktopSourceLoader.ts",
    "fluxer_app/src/features/voice/engine/EntranceSoundPlaybackEngine.ts",
    "fluxer_app/src/features/voice/engine/MediaEngineFacade.ts",
    "fluxer_app/src/features/voice/engine/VoiceRoomEventBinder.ts",
    "fluxer_app/src/features/voice/engine/v2/VoiceEngineV2AppMediaExecutionAdapter.tsx",
    "fluxer_app/src/features/voice/state/EntranceSoundListenerPrefs.ts",
    "fluxer_app/src/types/electron.d.ts",
    "fluxer_app_proxy/Dockerfile",
    "fluxer_desktop/electron-builder.config.cjs",
    "fluxer_desktop/package.json",
    "fluxer_desktop/src/common/DesktopConfig.ts",
    "fluxer_desktop/src/common/Types.ts",
    "fluxer_desktop/src/main/DesktopTray.ts",
    "fluxer_desktop/src/main/DisplayMedia.ts",
    "fluxer_desktop/src/main/Window.ts",
    "fluxer_desktop/src/main/WindowsScreenCaptureGuard.ts",
    "fluxer_desktop/src/main/index.ts",
    "fluxer_desktop/src/preload/index.ts",
    "packages/constants/src/AuditLogActionType.ts",
    "pnpm-lock.yaml",
    "fluxer_app/src/features/i18n/locales/en-US/messages.po",
    "fluxer_app/src/features/i18n/locales/pt-BR/messages.po",
]


def read_patches():
    path = os.path.join(check_patches.repo_root(), "tetatet", "PATCHES.md")
    with open(path, encoding="utf-8") as handle:
        return handle.read()


class FileListTest(unittest.TestCase):
    def test_every_upstream_file_of_the_stack_has_a_patches_row(self):
        self.assertEqual(check_patches.missing_rows(STACK_UPSTREAM_FILES, read_patches()), [])

    def test_the_list_holds_upstream_files_only(self):
        self.assertEqual([p for p in STACK_UPSTREAM_FILES if check_patches.is_fork_only(p)], [])
        self.assertEqual(len(STACK_UPSTREAM_FILES), len(set(STACK_UPSTREAM_FILES)))

    def test_listed_files_exist(self):
        root = check_patches.repo_root()
        self.assertEqual([p for p in STACK_UPSTREAM_FILES if not os.path.exists(os.path.join(root, p))], [])

    def test_git_history_agrees_with_the_list_when_it_is_available(self):
        root = check_patches.repo_root()
        base = check_patches.merge_base(root)
        if base is None:
            self.skipTest("no merge-base with upstream (shallow clone)")
        touched = [p for p in check_patches.upstream_files_touched(root, base) if not check_patches.is_fork_only(p)]
        listed = set(STACK_UPSTREAM_FILES)
        unlisted = [p for p in touched if p not in listed and "/i18n/locales/" not in p]
        self.assertEqual(unlisted, [], "add these to STACK_UPSTREAM_FILES and give each a PATCHES.md row")
        self.assertEqual(check_patches.missing_rows(touched, read_patches()), [])


class MatcherTest(unittest.TestCase):
    PATCHES = (
        "| File | Why | On sync |\n|---|---|---|\n"
        "| `a/b.ts` | x | y |\n"
        "| `a/c.ts`, `a/d.ts` (more) | x | y |\n"
        "| `.github/workflows/*` | x | y |\n"
        "not a row `a/e.ts`\n"
    )

    def test_exact_paths_and_globs_cover_a_file(self):
        self.assertEqual(
            check_patches.missing_rows(["a/b.ts", "a/c.ts", "a/d.ts", ".github/workflows/deep/x.yaml"], self.PATCHES),
            [],
        )

    def test_a_partial_path_or_a_prose_mention_does_not(self):
        self.assertEqual(check_patches.missing_rows(["b.ts", "a/e.ts", "a/f.ts"], self.PATCHES), ["a/e.ts", "a/f.ts", "b.ts"])

    def test_fork_only_paths_are_exempt(self):
        paths = [
            "tetatet/docs/x.md",
            "fluxer_app/src/features/tetatet/watch_party/x.ts",
            "fluxer_app/src/features/theme/bundled/x.css",
            "fluxer_desktop/src/main/tetatet/updater/x.ts",
            "fluxer_desktop/src/preload/tetatet/x.ts",
        ]
        self.assertEqual(check_patches.missing_rows(paths, ""), [])
        self.assertEqual(check_patches.missing_rows(["fluxer_desktop/src/main/Window.ts"], ""), ["fluxer_desktop/src/main/Window.ts"])


if __name__ == "__main__":
    unittest.main()
