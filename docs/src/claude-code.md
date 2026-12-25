# Claude Code

AI coding assistant CLI.

**Managed by:** `nix/home/default.nix`; the CLI version is pinned through mise in `nix/home/mise-global.toml`.

## Configuration

| Source | Purpose |
|--------|---------|
| `nix/home/configs/.agents/AGENTS.md` | Session rules, shared with Codex |
| `nix/home/configs/claude/settings.json` | Claude Code settings, plugins, and hook registration |
| `nix/home/configs/claude/statusline.sh` | Three-line statusline |
| `nix/home/configs/claude/agents/` | Custom agent definitions |
| `nix/home/configs/claude/hooks/` | Hook scripts linked by Home Manager |
| `nix/home/configs/claude/mods/` | Local Claude Code plugins |
| `nix/home/configs/.agents/skills/` | Skills shared with Codex |
| `nix/home/configs/claude/mcp.json` and `nix/home/configs/claude/profile-wiring.sh` | MCP server list and profile wiring |
| `nix/home/configs/executor/` | Apps the local Executor server proxies, and the script that applies them |

Remote OAuth MCP servers (Atlassian, Sentry, Parallel, Sosumi, Fastmail, Cloudflare, and the private ones in `~/.claude-personal/executor-apps.json`) sit behind one local Executor server (`launchd.agents.executor` in `nix/home/darwin/default.nix`, port 4312). Claude Code reaches them as the single `executor` entry in `mcp.json`, so each app is one tool named `mcp__executor__<server>` that takes `{ operation, input }`. Executor holds each upstream login and refreshes it in one process; parallel Claude sessions used to refresh one shared keychain token at once, and a server that rotates refresh tokens then revoked the grant. Claude authenticates to Executor with the per-start password in `~/.executor/v2/cli/server.json`, read by the `executor-mcp-headers` headersHelper. The `executor-apply` launchd agent runs `nix/home/configs/executor/apply.py` after each rebuild and at login: it adds missing apps and redeploys changed source apps, never deletes, and logs to `~/.local/state/executor/apply.log`. A new upstream login is a browser OAuth click in the Executor dashboard (run `executor`). Figma stays a direct entry because Figma admits only clients on its MCP catalog; `cua-driver` is a local stdio server. Both hosts install the binary from the one mise pin `"http:executor"` in `nix/home/mise-global.toml`; macOS launches it through the mise shim. On Windows the server runs from the `executor` unit of `rebuild` (`xpkg/configs/executor/install.nu`, described in `docs/src/xpkg.md`); `xpkg/configs/claude/mcp.nu` points the entry's headersHelper at `xpkg/configs/executor/mcp-headers.nu` and removes the four entries that moved behind Executor from `~/.claude.json`. `?tool_mode=per-app` lists one tool per app beside Executor's builtins (`search`, `describe`, `call`, `execute`, `resume`, `skills`), and passing `{}` to an app's tool lists its operations. Do not use `all-tools`: Cloudflare alone has about 3,000 tools, and Claude Code puts every tool name back into the context after each compaction, which fills it again until autocompact stops with a thrashing error.

Home Manager generates a writable settings file from the repository config during activation. The selected `friendly-korean` output style is generated from the shared `nix/home/configs/.agents/output-manner.md` rules.

The shared skill list in `nix/home/default.nix` links local skills into both Claude Code and Codex. It also fetches the pinned skill sources for `skill-creator`, `ego-browser` and `modern-web-guidance`.

Employer-internal Claude Code plugins are declared in the private overlay file `~/.claude-personal/plugins.private.json`, one entry per plugin: `{"<name>": {"repo": "<owner>/<repo>", "rev": "<40-hex commit>", "path": "<dir in repo>", "dropHooks": ["<event>", ...]}}`. During activation `nix/home/configs/claude/private-plugins.sh` fetches each pinned commit through `gh auth git-credential` into `~/.local/share/claude-plugins/<name>/<rev>+drop-<events>`, strips the listed hook events, prunes other revisions, and appends the directories to `env.CLAUDE_CODE_PLUGIN_DIRS` in the generated settings. Upgrading a plugin means changing its `rev` and running the rebuild.

## Local Plugins

`nix/home/configs/claude/settings.json` loads plugins from `nix/home/configs/claude/mods/`:

| Plugin | Role |
|--------|------|
| `wayseeker` | Keeps the user's instructions as a logic ledger per session, and carries stepped goals as its `step` and `check` tools |
| `resources` | Tracks owned processes and cross-session mutexes per session, guards Bash against a mutex another session holds or critical memory pressure (level 4, allowing cleanup/inspect commands), detects shell-launched processes, delivers pressure/load notices, and stops owned emulators and servers at session end |

A former `request` mod (`raise_approval_request`: the user approved a command in a dialog and the mod ran it with `bash -c`) was removed on 2026-12-10. On Team profiles Claude Code's built-in `cc-plugin-sec-default` refuses a mod's `$.process.run` of a Bash call the auto-mode classifier denied ("this repeats a Bash call that is not allowed; serve an allowed call at tool.run"), which was the mod's main use. Commands needing the user's go now go to the user in a one-line ```` ```bash ```` fence, whose tag gives the run button.

Compaction is the engine's own. `precomputeCompactionEnabled` in `settings.json` has it write the summary in the background before the limit. A former `bg-compact` mod answered compactions through the `session.compact` hook instead and was removed on 2026-12-08: the engine rewrites every row a hook returns as a new transcript row, and T3 Code, which keys rows by uuid, drew them a second time (15 of 15 hook-answered compactions in one session rewrote 11-153 old rows, while engine-handled ones keep the tail by reference in `compactMetadata.preservedSegment`). Instructions passed on a compaction also make the engine refuse its precomputed summary (reason `hook_rewrite`). The mod also put back a subagent's opening system-reminder rows (the `SubagentHandback` delivery rule) that an engine summary had dropped; whether engine 2.1.332 still drops them is unchecked.

Mod tests (`mods/*/hooks/*.test.ts`) import `claude-code/testing`, a synthetic module the claude binary injects (`describe`, `expect`, `mock`, `test`, `tier`), so `bun test` fails with "Cannot find module" on every mod. Run them with `claude plugin test .` from the mod folder; it takes a folder and runs every `*.test.ts` under it. `claude test ...` is a different thing: the wrapper reads `test` as a prompt and starts a session. The loader also requires that `$` be passed only into a function declared in the same file as the hook, never across an import, so a helper module takes plain values.

## Statusline

`nix/home/configs/claude/statusline.sh` renders three lines from the session data:

- **Line 1:** account email, folder, branch, staged and modified file counts, and pull request review state; model, effort, and thinking state appear at the right.
- **Line 2:** cost and context percentage, changed line counts, and session duration.
- **Line 3:** five-hour and weekly rate-limit usage, with reset times when available and `unknown` when the usage data is absent.

The script caches Git status briefly per session and right-aligns each row to the detected terminal width.

### Alternative considered: Starship native statusline

Starship ships [`starship statusline claude-code`](https://starship.rs/advanced-config/#statusline-for-claude-code) as a drop-in Claude Code statusline. Evaluated 2026-07-03 and **not adopted** — it is not feature-complete against the script above:

- Its three modules (`claude_model`, `claude_context`, `claude_cost`) cover only lines 1-2.
- Rate limits (line 3) exist only in the unmerged, stalled upstream PR [starship#7442](https://github.com/starship/starship/pull/7442) (`claude_usage` module), with no maintainer review as of 2026-06-21.
- There is no upstream module for effort/thinking, PR number + review state, or staged/modified file counts.

Revisit if #7442 merges and effort/PR modules land upstream.

## Hooks

The scripts under `nix/home/configs/claude/hooks/` are registered in `nix/home/configs/claude/settings.json` by event and tool matcher. For example, `git-push-guard.py` restricts pushes to `claude/*` branches unless the repository's explicit local bypass is enabled or the user ordered that push. For an ordered push, the denial names an approval file under `~/.local/state/claude/push-approvals/`; the agent writes the user's message there, and the guard checks it against the session transcript. One message approves one commit; `git-integrity-guard.py` separately denies force-push and commit bypass flags.
