# Homebrew

Declarative Homebrew managed by [nix-homebrew](https://github.com/zhaofengli/nix-homebrew), locked to the `Homebrew/brew` flake input.

**Managed by:** `nix/darwin/default.nix`

## Activation Policy

| Setting | Value |
|---------|-------|
| autoUpdate | false |
| upgrade | true |
| greedyCasks | true |
| cleanup | `zap` |
| extraFlags | `--force` |

## Brews (CLI formulas)

| Formula | Purpose |
|---------|---------|
| cloudflared | Cloudflare Tunnel client |
| git-absorb | Auto-fixup commits |
| git-filter-repo | Rewrite git history |
| mdbook | Build this documentation |
| libmagic | Library used by the `reuse` pipx tool |

## Casks (GUI apps)

| Cask | App |
|------|-----|
| raycast | Launcher |
| karabiner-elements | Keyboard remapping |
| linearmouse | Mouse/trackpad customization |
| discord | Messaging |
| bitwarden | Password manager |
| figma | Design tool |
| slack | Messaging |
| android-commandlinetools | Android SDK manager |
| temurin | OpenJDK (for Android builds) |
| google-chrome | Browser |
| notion | Notes |
| keybase | Encrypted messaging / file storage |
| openusage | Usage monitor |
| shottr | Screenshot utility |
| menubarx | Menu bar browser |
| proxyman | HTTP debugging proxy |
| ranolp/pins/thaw | Menu bar utility, held at 2.1.0 (see Pinned casks) |
| devdotfast/tap/whiteboard | Whiteboard (whiteboard.build), local-only (see Third-party taps) |

The `displaylink`, `obs`, `steam`, and `tailscale-app` casks are scoped to `ranolp-work-MBP-26` in `nix/darwin/default.nix`.

## Pinned casks

A Brewfile entry has no version field, so a cask that must stay at an old version is served from the local tap `ranolp/pins`. Its files live in `nix/darwin/homebrew-pins/Casks/`, copied verbatim from the `Homebrew/homebrew-cask` commit of that version; nix-homebrew syncs the directory into `/opt/homebrew/Library/Taps/ranolp/homebrew-pins` and trusts the tap. Declaring the cask by its full name (`ranolp/pins/<token>`) makes `brew bundle` reinstall an app that came from `homebrew/cask` from the pinned file once, after which `upgrade` sees it as current.

| Cask | Pinned at | Why |
|------|-----------|-----|
| thaw | 2.1.0 (`homebrew-cask` commit `f81965e07e80`) | 3.x requires macOS 27; this host runs macOS 26, so the greedy upgrade failed the whole rebuild |

To follow upstream again, delete the file and change the entry back to the bare token.

## Third-party taps

`devdotfast/tap` serves the Whiteboard cask. The tap is the `devdotfast-tap` flake input (`github:devdotfast/homebrew-tap`), pinned in `nix/flake.lock` and synced by nix-homebrew; only its `whiteboard` cask is trusted (`nix-homebrew.trust.casks`). The cask version lags the app (cask 0.4.0 while 0.5.2 shipped), and the app updates itself after install.

Whiteboard runs local-only: `DEV_FAST_TELEMETRY_DISABLED=1` is set in launchd env for the desktop app (`nix/darwin/default.nix`) and in every shell for the `whiteboard` CLI and MCP server (`nix/home/programs/telemetry.nix`). Whiteboard's telemetry config (`packages/review/src/telemetry-config.ts`, `isTelemetryOptedOut`) treats that variable as an opt-out regardless of the in-app setting, which also stops crash-dump upload. Sharing, GitHub sign-in and the hosted trace store send data only when invoked, so leaving them unused keeps everything in `~/.dev/`.

## Fonts (casks)

| Cask | Font |
|------|------|
| font-iosevka-nerd-font | Iosevka Nerd Font — terminal / editor |
| font-pretendard | Pretendard — UI / Korean text |
