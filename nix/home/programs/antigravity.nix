{ lib, pkgs, ... }:
{
  # A plugin in Antigravity's global customization root: its PreToolUse hook
  # denies every tool that spawns a Gemini subagent, and its rule sends the
  # sub-task to T3 Code's delegate_task (Codex or Claude) instead.
  home.file.".gemini/config/plugins/no-gemini-subagents".source =
    ../configs/antigravity/plugins/no-gemini-subagents;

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
