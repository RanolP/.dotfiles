# xpkg

The Windows counterpart to nix: one command installs every declared package, font and config on a Windows machine.

**Managed by:** `xpkg/install.nu`, run through the `rebuild` alias.

## `rebuild` is the apply command on every host

Every host has a `rebuild` shell alias that runs that host's apply command. When the user says "I ran rebuild", that command ran.

| Host | `rebuild` runs | Declared in |
| --- | --- | --- |
| Windows (nushell) | `nu ~/.dotfiles/xpkg/install.nu` | `xpkg/configs/nushell/config.nu` |
| macOS | `sudo darwin-rebuild switch --flake ~/.dotfiles/nix#ranolp-work-MBP-26` | `nix/home/darwin/default.nix` |
| Arch Linux on WSL | `home-manager switch --flake ~/.dotfiles/nix#ranolp-archwsl -b before-hm` | `nix/home/linux/default.nix` |

## How an agent installs something on Windows

The user asks for "install X" or "upgrade X". The agent's whole job is the declaration:

1. Add X to `xpkg/windows/default.toml` in the section that fits (table below).
2. If the installer code cannot express it yet, extend `xpkg/windows/install.nu`.
3. Verify without installing: `nu-check --debug xpkg/windows/install.nu` prints `true`, and `open xpkg/windows/default.toml | get <section>` shows the new entry.
4. Commit on `main` and hand over `rebuild`.

The user downloads and installs X by running `rebuild`. The agent never runs `winget install`, `wsl --install`, or a function from `install.nu` itself, even when the user said "install". On 2026-11-13 an agent ran `wsl --install archlinux` and a Build Tools install by hand instead of declaring them, and the user had to stop it.

## What `rebuild` does on Windows

`xpkg/install.nu` relaunches itself elevated through gsudo once when it is not admin; every later step inherits that elevation. It then runs its units concurrently wherever one does not need another's result:

1. **Settings, in the background** -- `xpkg/configs/install.nu --system` starts as a background job and runs the units that only write the registry, powercfg or Defender preferences, all at the same time: keyboard, lock, explorer, smartappcontrol, defender (excludes `~/Projects` from scans), onedrive, theme, chrome, audio, littlebigmouse, bin.
2. **Packages, in the foreground** -- `xpkg/windows/install.nu` applies `xpkg/windows/default.toml` while the settings run. It keeps the terminal because the WSL `passwd` prompt needs it; each winget or direct install prints its result line when it finishes. A Packages failure is recorded rather than aborting, so the settings output still prints and `rebuild` exits non-zero at the end.
3. **Refresh `PATH`** from the registry, so tools a package just installed are found by the later steps.
4. **Settings output** -- the captured output of step 1 prints under `== Settings`.
5. **Configs and Fonts** -- `xpkg/configs/install.nu --rebuild` renders the nushell and mise configs from the shared `nix/home/configs` sources and runs `mise install`, one after the other. Then it runs every remaining unit at the same time: gitconfig, gnupg, espanso, firefox, terminal, rex, prismlauncher, keybase, sandollcloud, vscode, claude, executor, codex, opencode, pi, and Fonts (`xpkg/apps/@fonts/install.nu`, which downloads every font in `fonts.toml` and installs it for the current user). vscode, claude, executor, codex, pi and opencode run only when that tool is installed.

The executor unit (`xpkg/configs/executor/install.nu`) is the Windows form of the macOS `executor` and `executor-apply` launchd agents (`docs/src/claude-code.md`). Its binary is the mise pin `"http:executor"` in `nix/home/mise-global.toml`, the one pin macOS uses too. On every run the unit:

1. Writes the `Executor` value under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` as `"%SystemRoot%\System32\conhost.exe" --headless "<mise install path>\executor.exe" serve --service`. The value names mise's versioned install directory, so the unit rewrites it every run. `conhost --headless` runs the console binary with no window at sign-in.
2. Starts that same command when nothing answers `http://127.0.0.1:4312/api/service`. It starts the server through `run-unelevated` and `Start-Process`, so the server runs outside the rebuild's admin token and does not hold the unit's output. A server that is already running keeps the data directory (`~/.executor/v2/cli`) until sign-out, even an older version after a bump; the unit does not stop it, and the new Run value takes over at the next sign-in.
3. Runs `nix/home/configs/executor/apply.py` with mise's python against `nix/home/configs/executor/apps.json` and `~/.claude-personal/executor-apps.json`. The output goes to the unit's block and to `~/.local/state/executor/apply.log`, and a failed app fails the unit. Unlike macOS, apply runs only at `rebuild`, not at every sign-in. The apps stay in the server's database between sign-ins.

Claude Code on Windows runs an MCP `headersHelper` through `cmd.exe`. `xpkg/configs/claude/mcp.nu` therefore sets the `executor` entry's helper to the absolute `nu.exe` that ran it, followed by `xpkg/configs/executor/mcp-headers.nu`. That script prints the per-start password from `server.json` as a bearer header. The same file removes the `atlassian`, `sentry`, `parallel` and `sosumi` entries, now behind Executor, and `rea`, which only the `reverse-engineer` agent loads, from `~/.claude.json`; the merge deletes nothing else. `nu xpkg/configs/claude/mcp.nu --target <copy>` runs the merge on a copy instead.

gitconfig stays one unit, because concurrent `git config` writers collide on `.gitconfig.lock`. prismlauncher needs the JDK, pi needs pnpm, and Fonts needs uv on a cache miss; all three come from `mise install`, which is why that step finishes first.

Each unit is a `nu <script>` child whose stdout and stderr are captured together (`xpkg/utils/parallel.nu`). When a unit finishes, one block prints: `ok <name>  1.2s` in green or `!! <name>  exit N` in red, then the unit's output indented 6 spaces. Blocks appear in finishing order and never interleave. Colours the unit script prints itself survive the capture; an external tool it runs sees a pipe instead of a terminal and may print without colour. The last line is `== rebuild done in <N>s`, the wall time of the elevated run. When Packages, Settings or Configs and Fonts failed, a red `!! failed: <groups>` line follows it and `rebuild` exits 1.

After the elevation, `rebuild` shows a progress panel instead of the plain output when all of these hold: stdout is a terminal, `uv` is found on `PATH` or through `mise which uv`, `XPKG_NO_PANEL` is unset, and every `[wsl.<distro>]` is already listed by `wsl -l -q` (a first boot needs the terminal for `passwd`). The panel is `xpkg/utils/panel.py`, run as `uv run --with rich==15.0.0 python xpkg/utils/panel.py <events-file> -- nu xpkg/install.nu`. It re-runs `xpkg/install.nu` as its child with `XPKG_NO_PANEL=1`, so the child takes the plain path, with `XPKG_EVENTS=<events-file>` set. The events file is `$nu.temp-dir/xpkg-rebuild-<timestamp>/events.jsonl`, and the child's stdout and stderr go to `events.log` beside it. The panel creates `events.log` only once the child has started; when `uv` or the panel fails before that (for example offline with rich not yet cached), `rebuild` prints `!! panel did not start (exit N); running plain` and runs the plain path instead. With `XPKG_EVENTS` set, `xpkg/utils/events.nu` appends one JSON line per group start or end, per `run-units` unit (`xpkg/utils/parallel.nu`, grouped by `XPKG_GROUP`) and per Packages install, uninstall or WSL step. The panel is not fullscreen: it is a rich `Live` region drawn in place under the prompt, at most as tall as the terminal, whose last frame stays on screen when the run ends. While the run lasts it draws a header with the elapsed seconds, a Timeline and the line `√ N done  N running  N waiting  × N failed`; a failed unit shows there as a red `[×]` row, and its output plus the reboot notices print once the panel closes. The Timeline has one row per unit of every group (Settings, Packages, Configs; Fonts is a Configs unit) in completion order: finished units in the order they finished, then running units in the order they started, then waiting ones. Each row is the unit's marker (`[√]` done, `[|]` running, `[ ]` waiting or `[×]` failed), its name, one `━` block per second it ran in, each block one slot of the row with a blank cell after it so the blocks line up in a one-second grid across rows; a block fills at half-cell resolution for the part of that second the unit covered, so a running bar grows every frame rather than once a second; the bar area always shows four seconds at a fixed slot width, and once the run passes 4s it scrolls a cell at a time to keep the latest four seconds in view, with the axis labelling each visible second (a unit shorter than a second still gets a stub; a waiting unit has no blocks yet), and its seconds. No box scrolls or shows a scrollbar: on every update and resize each box redraws only the rows that fit, so the Timeline starts at the first running or waiting unit (finished rows slide out the top) and shows the last rows once everything has finished. When the child exits the panel draws one last frame and prints under it only each failed unit as `!! <group>/<unit> exit N` with its last output lines indented under it, each notice line, and `log: <path to events.log>` when something failed; it then exits with the child's code. Ctrl+C kills the child's process tree and exits 130. Set `XPKG_NO_PANEL=1` to get the plain output. `uv run --with rich==15.0.0 python xpkg/utils/panel.py --selftest` runs the panel's event-handling checks.

Run on its own, `xpkg/configs/install.nu` relaunches itself elevated when needed and applies every config, the settings units included, in one parallel group after `mise install`. It does not install fonts.

Inside Packages, winget and msiexec installs stay serial, because Windows Installer allows one MSI install at a time. An install that exits with 0x8A150102 (winget) or 1618 (msiexec), both meaning another install is running, is retried up to 10 times, 15 s apart. `[direct.*]` installers download in parallel, then install one at a time.

## `xpkg/windows/default.toml`

The packages step reads `winget list` once, skips everything already installed, installs the rest, and never uninstalls anything except ids listed in `remove`. winget refuses to uninstall a user-scope package (OneDrive is one) from an elevated shell, so for each `remove` id that `winget list --scope user` finds, the elevated packages step runs `winget uninstall --scope user` unelevated through `run-unelevated` (`xpkg/utils/@windows/bootstrap.nu`, which is `gsudo -i Medium`); every other id uninstalls elevated as before.

| Section | Holds | Installed with |
| --- | --- | --- |
| `[winget] packages` | winget ids for every Windows machine | `winget install -eh --id <id>` |
| `[profiles.<hostname>] packages` | winget ids for one machine only | same |
| `[winget.override]` | `"<id>" = "<installer args>"` for an id whose default install is not what is wanted | `winget install ... --override "<args>"` |
| `skip_dependencies` | ids installed with `--skip-dependencies` | |
| `remove` | ids to uninstall when present | `winget uninstall` |
| `[direct."<name>"]` | software not on winget: `url`, silent `args`, optional zip `member`, optional `version`; `<name>` is the start of its installed DisplayName, and with `version` an installed entry below it (compared per dotted component) counts as missing | download, then run the installer or `msiexec` |
| `[wsl.<distro>]` | a `wsl --list --online` distro name and its `user`; optional `sparse = true` | `wsl --install <distro> --no-launch`, then first-boot setup; `sparse` runs `wsl --manage <distro> --set-sparse true --allow-unsafe` on an existing distro |

A winget package installed but not declared is reported as a warning only.

### Overrides apply on first install only

An installed package is skipped, so changing its `[winget.override]` line does nothing on a machine that already has it. Change the installed components by hand (for Visual Studio, the Visual Studio Installer's Modify), or uninstall it and run `rebuild`.

`Microsoft.VisualStudio.BuildTools` is the current override. Its bare install has no compiler, so the override adds the C++ build tools workload, MSVC x64/x86 and the Windows 11 SDK 10.0.26100. The `msvc` config unit puts the current MSVC `Hostx64\x64` bin dir on the user PATH so nvcc finds cl.exe.

### WSL distros

For each `[wsl.<distro>]` missing from `wsl -l -q`, while the registry key `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending` exists, the distro is skipped with a "reboot, then rebuild" notice. Otherwise:

1. `wsl --install <distro> --no-launch`.
2. If the distro still does not exist, the machine lacked the Virtual Machine Platform feature: `wsl --install` only turned it on and exited 0. `rebuild` prints `reboot Windows, then run rebuild again` and stops for that distro.
3. `xpkg/windows/wsl-first-boot.sh` runs as root: it initialises the pacman keyring, installs sudo, creates `user` in `wheel`, and writes `/etc/wsl.conf` with systemd on, `user` as the default, and an `[automount]` section (`enabled = true`, `options = "metadata"`, `mountFsTab = true`) so Linux permissions set with `chmod` on `/mnt/c` files are kept.
4. `passwd <user>` asks the user for a password in the terminal.
5. `wsl --terminate <distro>` so `wsl.conf` takes effect.

A distro that already exists is skipped, so the first-boot script never re-runs on it, except for `sparse = true`: when `fsutil sparse queryflag` on `<BasePath>\ext4.vhdx` (`BasePath` from the distro's `HKCU\Software\Microsoft\Windows\CurrentVersion\Lxss` key) says the file is not sparse, `rebuild` runs `wsl --terminate <distro>` then `wsl --manage <distro> --set-sparse true --allow-unsafe` and prints a `!!` line on failure. `--allow-unsafe` is required because Microsoft disabled sparse VHD in WSL 2.7 citing potential data corruption, so the key is opt-in. An already-sparse distro prints `==`.

`xpkg/setup-scripts/linux/arch.sh` is the one-time bootstrap, run standalone as `bash xpkg/setup-scripts/linux/arch.sh` or through `xpkg/setup-scripts/sh.sh`: its system phase installs git and nix, enables `nix-daemon.socket`, configures flakes and WSL automount metadata, and creates `/nix/store`; its home phase clones the dotfiles only when absent and runs the first home-manager switch. After that, `rebuild` is `home-manager switch --flake ~/.dotfiles/nix#ranolp-archwsl -b before-hm`, which also runs `sudo pacman -Sy --needed archlinux-keyring` (sync db and keyring first) and then `sudo pacman -Su --needed <missing arch.pacman.packages>` (full upgrade plus every declared package not yet installed) on every switch; it prompts for the sudo password, so run it in a terminal.

Windows `rebuild` owns distro creation and `sparse`; it never reaches into an existing distro beyond `sparse`. After first boot, the user runs the distro's own `rebuild` once. The script also runs standalone on any Arch machine as the normal user, while `system` or `home` as its argument runs that phase alone.

### First install: the `setup` entry

The root `setup` file, served at `https://dotfiles.ranolp.dev/setup`, is one file that is valid POSIX sh, cmd batch and PowerShell at once, so the same URL bootstraps from any of the three shells:

- sh (Arch Linux, or Git Bash on Windows): `curl -fsSL https://dotfiles.ranolp.dev/setup | sh`
- PowerShell: `irm https://dotfiles.ranolp.dev/setup | iex`
- cmd: `curl -fsSL https://dotfiles.ranolp.dev/setup -o %TEMP%\setup.cmd && %TEMP%\setup.cmd`

Each shell reads past the other two branches: sh sees line 1 as an `echo` to `/dev/null` and exits on line 3, cmd sees lines 2 and 3 as labels and stops at `@exit /b`, and PowerShell sees lines 1 to 6 as a here-string piped to `Out-Null`. Under cmd the first line echoes `echo @'` and `@'` before anything runs; that noise is harmless. The file stays LF: cmd runs it correctly with LF line endings, while CRLF would break the sh branch.

The sh branch runs `xpkg/setup-scripts/sh.sh`, which pipes `linux/arch.sh` into `bash` on Arch (detected from `/etc/os-release`), hands Git Bash (`uname -s` starting `MINGW` or `MSYS`) to the PowerShell script below, and exits 1 on anything else. The cmd and PowerShell branches both run `xpkg/setup-scripts/windows.ps1` (Windows PowerShell 5.1 compatible), which installs `Git.Git` and `Nushell.Nushell` through winget only when `winget list --exact --id <id>` reports them absent, reloads `Path` from the registry, clones `https://github.com/RanolP/.dotfiles.git` to `~\.dotfiles` only when that path is missing (an existing checkout is never touched), then runs `nu ~\.dotfiles\xpkg\install.nu`, the same entry as `rebuild`. Each step prints `==`, `++` or `!!` like `arch.sh`; a failed step throws rather than calling `exit`, so `irm | iex` does not close the caller's window.
