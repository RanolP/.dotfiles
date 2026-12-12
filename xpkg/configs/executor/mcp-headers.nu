#!/usr/bin/env nu

# Windows counterpart of nix/home/configs/executor/mcp-headers.sh, which needs
# macOS's /usr/bin/plutil: Claude Code's headersHelper for
# the `executor` MCP server. Prints the local Executor's per-start service
# password as a bearer header, read at connect time because it changes on every
# server start. xpkg/configs/claude/mcp.nu writes this script, run by the
# absolute nu.exe path, into ~/.claude.json: Claude Code on Windows runs the
# helper through cmd.exe, so the command names no shell builtin and needs no
# PATH lookup.
let dir = ($env.EXECUTOR_DATA_DIR? | default ($nu.home-dir | path join '.executor' 'v2' 'cli'))
let registration = ($dir | path join 'server.json')
let password = try { open --raw $registration | from json | get password } catch {
    print -e $"executor-mcp-headers: no password in ($registration); is the executor server running? \(HKCU Run value Executor, set by xpkg/configs/executor/install.nu\)"
    exit 1
}
print ({Authorization: $"Bearer ($password)"} | to json --raw)
