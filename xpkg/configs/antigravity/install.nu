#!/usr/bin/env nu

# Antigravity's global MCP file is ~/.gemini/config/mcp_config.json (its
# builtin docs: agy-customizations/docs/mcp_servers.md). Keep every server the
# app or the user wrote and put the repo's on top, as xpkg/configs/pi/install.nu
# does for mcp.json. The shared file names the macOS stdio wrapper; Windows
# runs the nu script.
let home = $nu.home-dir
let nix = $'($home)/.dotfiles/nix/home/configs'
let dir = $'($home)/.gemini/config'
mkdir $dir

print $"     (ansi blue)Merge(ansi reset) mcp_config.json"
let path = $'($dir)/mcp_config.json'
let live = (if ($path | path exists) { try { open $path } catch { null } } | default {})
let repo = (open $'($nix)/antigravity/mcp_config.json'
    | update mcpServers.executor {
        command: ($nu.current-exe | str replace --all '\' '/')
        args: [$'($home | str replace --all '\' '/')/.dotfiles/xpkg/configs/executor/mcp-stdio.nu']
    })
let servers = ($live | get -o mcpServers | default {}) | merge $repo.mcpServers
$live | merge $repo | upsert mcpServers $servers | to json --indent 2 | save -f $path
