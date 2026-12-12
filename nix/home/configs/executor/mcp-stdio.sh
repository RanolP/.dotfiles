#!/bin/sh
# The stdio command Codex, opencode and pi run for their `executor` MCP server
# (Claude Code uses HTTP plus mcp-headers.sh instead). Reads the local
# Executor's per-start service password and URL from server.json and execs
# `executor mcp --host <url>` with EXECUTOR_API_KEY set; stdin and stdout are
# the MCP stream. The binary is the mise pin "http:executor".
registration="${EXECUTOR_DATA_DIR:-$HOME/.executor/v2/cli}/server.json"
password=$(/usr/bin/plutil -extract password raw -o - "$registration" 2>/dev/null) &&
  url=$(/usr/bin/plutil -extract url raw -o - "$registration" 2>/dev/null) || {
  echo "executor-mcp-stdio: no password or url in $registration; is the executor launchd agent running? (launchctl print gui/$(id -u)/org.nix-community.home.executor)" >&2
  exit 1
}
export EXECUTOR_API_KEY="$password"
executor="$HOME/.local/share/mise/shims/executor"
[ -x "$executor" ] || executor=executor
exec "$executor" mcp --host "$url"
