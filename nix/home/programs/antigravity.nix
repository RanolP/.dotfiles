{ lib, pkgs, ... }:
{
  # A plugin in Antigravity's global customization root: its PreToolUse hook
  # denies every tool that spawns a Gemini subagent, and its rule sends the
  # sub-task to T3 Code's delegate_task (Codex or Claude) instead.
  home.file.".gemini/config/plugins/no-gemini-subagents".source =
    ../configs/antigravity/plugins/no-gemini-subagents;

  # Global MCP servers live in ~/.gemini/config/mcp_config.json. Keep every
  # server the app wrote and put the repo's on top (same merge as piMcp).
  home.activation.antigravityMcp = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    out="$HOME/.gemini/config/mcp_config.json"
    repo=${../configs/antigravity/mcp_config.json}
    run mkdir -p "$HOME/.gemini/config"
    live="$out"
    [ -s "$live" ] || live=${pkgs.writeText "antigravity-mcp-empty.json" "{}"}
    if ! run sh -c '${pkgs.jq}/bin/jq -s ".[0] + .[1] + {mcpServers: ((.[0].mcpServers // {}) + .[1].mcpServers)}" "$1" "$2" > "$0.merged" && chmod 0644 "$0.merged" && mv "$0.merged" "$0"' "$out" "$live" "$repo"; then
      echo "antigravityMcp: jq merge of $live (live) with $repo (repo) into $out failed; see the jq error above. $out is unchanged." >&2
      rm -f "$out.merged"
      exit 1
    fi
  '';

  # Antigravity rewrites config.json whenever a plugin is toggled, so only the
  # one key is set here and every other key the app wrote is kept. The built-in
  # swarm plugin fans work out to parallel Gemini agents.
  home.activation.antigravitySwarmOff = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    out="$HOME/.gemini/config/config.json"
    run mkdir -p "$HOME/.gemini/config"
    live="$out"
    [ -f "$live" ] || live=${pkgs.writeText "antigravity-empty.json" "{}"}
    if ! run sh -c '${pkgs.jq}/bin/jq ".plugins.swarm.enabled = false" "$1" > "$0.merged" && chmod 0644 "$0.merged" && mv "$0.merged" "$0"' "$out" "$live"; then
      echo "antigravitySwarmOff: jq edit of $live into $out failed; see the jq error above. $out is unchanged." >&2
      rm -f "$out.merged"
      exit 1
    fi
  '';
}
