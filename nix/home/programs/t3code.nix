{ lib, pkgs, ... }:
let
  # T3 Code rewrites its settings files in place whenever a setting changes,
  # so they are neither read-only links nor full overwrites: keep every key
  # the app wrote and put the repo keys on top (shallow merge, repo wins).
  # The repo files hold only chosen preferences; onboarding stamps, device
  # IDs, window bounds and per-project overrides stay app state. A running
  # T3 Code keeps its in-memory copy, so quit it before the rebuild or the
  # app's next write reverts the merge.
  # The merged file is written beside the live one and moved over it, so a
  # failed merge leaves the live file untouched.
  mergeJson = name: repo: ''
    out="$HOME/.t3/userdata/${name}"
    run mkdir -p "$HOME/.t3/userdata"
    live="$out"
    [ -f "$live" ] || live=${pkgs.writeText "t3code-empty.json" "{}"}
    if ! run sh -c '${pkgs.jq}/bin/jq -s ".[0] + .[1]" "$1" "$2" > "$0.merged" && chmod 0644 "$0.merged" && mv "$0.merged" "$0"' "$out" "$live" "${repo}"; then
      echo "t3codeSettings: jq merge of $live (live) with ${repo} (repo) into $out failed; see the jq error above. $out is unchanged." >&2
      rm -f "$out.merged"
      exit 1
    fi
  '';
in
{
  home.activation.t3codeSettings = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    ${mergeJson "settings.json" ../configs/t3code/settings.json}
    ${mergeJson "client-settings.json" ../configs/t3code/client-settings.json}
  '';
}
