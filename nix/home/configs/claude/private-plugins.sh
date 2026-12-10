#!/bin/sh
# Materialize the Claude Code plugins declared in a private JSON file and add
# their directories to CLAUDE_CODE_PLUGIN_DIRS in the generated settings.json.
# Run by the claudeSettings activation in nix/home/default.nix.
#
# Usage: private-plugins.sh <declaration.json> <settings.json>
#
# The declaration lives outside this public repo because the plugins are
# employer-internal. Each entry pins a commit; changing `rev` is the upgrade:
#   {
#     "<name>": {
#       "repo": "<owner>/<repo>",        GitHub repository (private is fine)
#       "rev": "<40-char commit SHA>",
#       "path": "<dir holding .claude-plugin/>",
#       "dropHooks": ["Stop"]            hook events removed from hooks/hooks.json
#     }
#   }
# A pinned rev is fetched once into ~/.local/share/claude-plugins/<name>/<rev>
# (suffixed "+drop-<events>", so editing dropHooks refetches) with the
# user's gh credentials. A failed fetch warns and leaves that plugin
# out of this generation instead of aborting the activation.
set -eu

decl="$1"
settings="$2"
root="$HOME/.local/share/claude-plugins"
dirs=""

for name in $(jq -r 'keys[]' "$decl"); do
  repo=$(jq -r --arg n "$name" '.[$n].repo' "$decl")
  rev=$(jq -r --arg n "$name" '.[$n].rev' "$decl")
  path=$(jq -r --arg n "$name" '.[$n].path' "$decl")
  case "$rev" in
    *[!0-9a-f]* | "") echo "private-plugins: $name: rev must be a 40-char commit SHA, got '$rev'" >&2; continue ;;
  esac
  if [ "${#rev}" -ne 40 ]; then
    echo "private-plugins: $name: rev must be a 40-char commit SHA, got '$rev'" >&2
    continue
  fi

  drop=$(jq -c --arg n "$name" '.[$n].dropHooks // [] | sort' "$decl")
  dest="$root/$name/$rev$(jq -rn --argjson d "$drop" '"+drop-" + ($d | join(","))')"
  if [ ! -d "$dest" ]; then
    tmp=$(mktemp -d)
    if git -C "$tmp" init -q \
      && git -C "$tmp" -c credential.helper= -c 'credential.helper=!gh auth git-credential' \
        fetch -q --depth 1 "https://github.com/$repo.git" "$rev" \
      && git -C "$tmp" archive FETCH_HEAD "$path" | tar -x -C "$tmp" \
      && [ -d "$tmp/$path/.claude-plugin" ]; then
      hooks="$tmp/$path/hooks/hooks.json"
      if [ -f "$hooks" ]; then
        jq --argjson drop "$drop" \
          '.hooks |= with_entries(select(.key as $k | $drop | index($k) | not))' \
          "$hooks" > "$hooks.new" && mv "$hooks.new" "$hooks"
      fi
      mkdir -p "$root/$name"
      mv "$tmp/$path" "$dest"
      echo "private-plugins: $name: fetched $repo@$rev"
    else
      echo "private-plugins: $name: fetch of $repo@$rev failed; plugin left out" >&2
    fi
    rm -rf "$tmp"
  fi
  [ -d "$dest" ] || continue

  # Keep only the pinned rev on disk.
  for old in "$root/$name"/*; do
    [ "$old" = "$dest" ] || rm -rf "$old"
  done
  dirs="$dirs:$dest"
done

[ -n "$dirs" ] || exit 0
jq --arg add "${dirs#:}" \
  '.env.CLAUDE_CODE_PLUGIN_DIRS = ([.env.CLAUDE_CODE_PLUGIN_DIRS // empty, $add] | join(":"))' \
  "$settings" > "$settings.new" && mv "$settings.new" "$settings"
