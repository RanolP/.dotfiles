#!/bin/sh
# Claude Code's headersHelper for the `executor` MCP server: prints the local
# Executor's per-start service password as a bearer header. With that bearer
# Executor grants the loopback client directly (no OAuth), so Claude holds no
# refreshable token and only Executor refreshes the upstream logins. The
# password changes on every server start, which is why it is read at connect
# time instead of being written into mcp.json.
registration="${EXECUTOR_DATA_DIR:-$HOME/.executor/v2/cli}/server.json"
password=$(/usr/bin/plutil -extract password raw -o - "$registration" 2>/dev/null) || {
  echo "executor-mcp-headers: no password in $registration; is the executor launchd agent running? (launchctl print gui/$(id -u)/org.nix-community.home.executor)" >&2
  exit 1
}
printf '{"Authorization":"Bearer %s"}\n' "$password"
