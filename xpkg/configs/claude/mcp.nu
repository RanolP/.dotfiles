#!/usr/bin/env nu

# ~/.claude.json is Claude Code's mutable runtime state (projects, tokens,
# caches), so unlike the other configs it is MERGED, never copied: only the
# declared mcpServers keys are set, and every other key stays as found.
#
# Two Windows adjustments to the shared mcp.json:
# - executor.headersHelper names a macOS path; it becomes the absolute nu.exe
#   running xpkg/configs/executor/mcp-headers.nu (Claude Code runs the helper
#   through cmd.exe, so nothing relies on PATH or a Unix shell).
# - atlassian, sentry, parallel and sosumi moved behind the executor entry, and
#   rea loads only inside the reverse-engineer agent (its own mcpServers); the
#   merge never deletes, so exactly those five names are removed.
def main [
    --target: path  # the file to merge into; defaults to ~/.claude.json
] {
    let home = $nu.home-dir
    let target = ($target | default $'($home)/.claude.json')
    let backup = $'($target).xpkg.backup'
    let tmp = $'($target).xpkg.tmp'
    let fwd = {|p| $p | str replace --all '\' '/' }
    let helper = $'"(do $fwd $nu.current-exe)" "(do $fwd $home)/.dotfiles/xpkg/configs/executor/mcp-headers.nu"'
    let declared = (
        open --raw $'($home)/.dotfiles/nix/home/configs/claude/mcp.json' | from json | get mcpServers
        | update executor.headersHelper $helper
    )
    let retired = [atlassian sentry parallel sosumi rea]

    if not ($target | path exists) {
        error make --unspanned { msg: $'($target) is missing; start Claude Code once to create it' }
    }
    let state = try { open --raw $target | from json } catch {|e|
        error make --unspanned { msg: $'($target) is not valid JSON, left untouched: ($e.msg)' }
    }

    print $"     (ansi blue)Merge(ansi reset) mcpServers \(($declared | columns | str join ', ')\) into ($target)"
    let current = ($state | get -o mcpServers | default {})
    let gone = ($retired | where {|n| $n in ($current | columns) })
    if ($gone | is-not-empty) {
        print $"     (ansi blue)Remove(ansi reset) mcpServers \(($gone | str join ', ')\), retired from the user scope"
    }
    if not ($backup | path exists) { cp $target $backup }
    let merged = ($state | upsert mcpServers ($current | reject --optional ...$retired | merge $declared))
    $merged | to json --indent 2 | save -f $tmp
    mv --force $tmp $target
}
