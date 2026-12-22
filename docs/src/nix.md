# Nix

System configuration layer. Managed by nix-darwin with home-manager.

**Managed by:** nix flake (`nix/flake.nix`)

## Flake Inputs

| Input | Source | Notes |
|-------|--------|-------|
| nixpkgs | nixpkgs-unstable | Main package set |
| nixpkgs-mise | pinned nixpkgs revision | Supplies the cached aarch64-darwin mise package |
| nix-darwin | LnL7/nix-darwin master | macOS system config |
| home-manager | nix-community master | User config |
| homebrew-brew | Homebrew/brew | Locked Homebrew source |
| nix-homebrew | zhaofengli/nix-homebrew | Declarative Homebrew integration |
| nur | nix-community/NUR | Community package set, including Firefox add-ons |

## Overlays

- **nixpkgs-mise:** overlays the pinned `mise` package on macOS to use the cached aarch64-darwin binary.
- **nur:** exposes the NUR package set as `pkgs.nur` (Firefox add-ons).

## Nix Settings

| Setting | Value |
|---------|-------|
| experimental-features | `nix-command`, `flakes` |
| optimise.automatic | true |

## Home Packages (nix, not mise)

| Package | Purpose |
|---------|---------|
| age | Encryption tool |
| ffmpeg | Composes Jira QA review videos |
| gnupg | GPG toolchain |
| nix-your-shell | nix develop/nix-shell → nushell |

macOS adds `pinentry_mac`, `pinentry-tty`, `xcodes`, `docker-compose`, `gmp`, and `libyaml` in `nix/home/darwin/default.nix`. Home Manager links the Compose plugin and installs the Xcodes release binary from `nix/home/darwin/packages/xcodes.nix`.

## macOS Defaults

`nix/darwin/default.nix` enables Touch ID for `sudo`, hides the Dock automatically, disables recent apps, shows file extensions and hidden files in Finder, selects dark appearance, speeds up key repeat, and enables trackpad clicking and three-finger drag. It also disables the Bluetooth menu-bar item.

The activation script assigns the bottom-left Dock hot corner to Lock Screen, maps F18 to the Korean input toggle, disables Spotlight's Cmd+Space shortcut, and maps Cmd+Shift+S to the screenshot toolbar. It also disables the macOS 26 SwiftUI glass effect.

The activation script also sets Spotlight's privacy list (`Exclusions` in `/System/Volumes/Data/.Spotlight-V100/VolumeConfiguration.plist`) to exactly `spotlightExclusions` in `nix/darwin/default.nix`, and restarts `mds` when the list changed. The list holds app data directories under `~/Library/Application Support` that apps rewrite every few minutes. A 15-minute sample of changed files on 2026-12-10 picked them: Firefox profiles, T3 Code, Notion, Figma, VS Code and Slack. `rhobot` joined on 2026-12-22: its pnpm install experiments under `code/cache` produced about 110,000 file events in 12 seconds, and `mdworker_shared` was caught opening those files. Hidden dot-directories (`.git`, `.codex`, `.local`) and `~/Library/Caches` were busier but Spotlight already skips them, so they need no entry. An entry added through System Settings is overwritten on the next rebuild; the activation prints the old list so it can be copied into `spotlightExclusions`.

TCC (macOS privacy control) guards that plist even from root: without Full Disk Access for the terminal app that runs `darwin-rebuild`, opening it fails with `EPERM`, and the activation prints a skip line instead of aborting. On 2026-12-10 the first rebuild aborted on that error, since the activation script runs under `set -e`. The same day a probe in `~/Documents` showed that macOS 26.7 still indexes a directory holding a `.metadata_never_index` file, while it skips a directory whose name ends in `.noindex`; so a marker file is no substitute for the privacy list.

## Services

macOS enables Syncthing and Espanso through Home Manager. Espanso's signed 2.3.0 app is downloaded and copied during activation; its match packages are declared in `nix/home/darwin/default.nix`.
