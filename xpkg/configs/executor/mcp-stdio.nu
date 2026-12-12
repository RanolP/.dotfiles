#!/usr/bin/env nu

# Windows counterpart of nix/home/configs/executor/mcp-stdio.sh: the stdio
# command Codex, opencode and pi run for their `executor` MCP server. It reads
# the local Executor's per-start service password from server.json, exports it
# as EXECUTOR_API_KEY and runs `executor mcp --host <url>`, whose stdin and
# stdout are the MCP stream. The agents' PATH has no mise install dirs, so the
# binary comes from `mise which`.
def main [] {
    let dir = ($env.EXECUTOR_DATA_DIR? | default ($nu.home-dir | path join '.executor' 'v2' 'cli'))
    let registration = ($dir | path join 'server.json')
    let server = try { open --raw $registration | from json } catch {
        print -e $"executor-mcp-stdio: cannot read ($registration); is the executor server running? \(HKCU Run value Executor, set by xpkg/configs/executor/install.nu\)"
        exit 1
    }
    let r = (do -i { ^mise which executor } | complete)
    let exe = if $r.exit_code == 0 { $r.stdout | str trim } else { which executor | get -o 0.path }
    if ($exe | is-empty) {
        print -e "executor-mcp-stdio: no executor binary from mise or PATH"
        exit 1
    }
    $env.EXECUTOR_API_KEY = $server.password
    ^$exe mcp --host $server.url
}
