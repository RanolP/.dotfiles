# Raycast

Launcher. Replaces Spotlight.

**Managed by:** Homebrew cask

Spotlight's Cmd+Space shortcut (symbolic hotkey ID 64) is disabled via the activation script in `nix/darwin/default.nix`.

## Windows

**Managed by:** winget (msstore id `9PFXXSHC64H3` in `xpkg/windows/default.toml`)

Win+V opens Raycast's Clipboard History instead of Windows' own. `xpkg/configs/explorer/install.nu` sets `DisabledHotkeys` to `V` under `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced`, so Explorer no longer registers Win+V; this applies after Explorer restarts or the next sign-in.

The Raycast side is set once by hand in **Settings → Clipboard History → Hotkey**. Raycast keeps its settings in `%LOCALAPPDATA%\Raycast\settings_v2.db`, an encrypted database whose key is DPAPI-protected (`creds\BackendDBKey.dpapi`), so `rebuild` cannot write the hotkey.
