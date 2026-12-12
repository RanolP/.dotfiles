#!/usr/bin/env nu

# T3 Code's terminal panel takes its shell from T3CODE_TERMINAL_SHELL and,
# when that is unset on Windows, falls back to pwsh/powershell before cmd
# (resolveShellCandidates in T3's server.asar). Point it at nu.exe by absolute
# path: T3 passes no extra args to a shell it does not special-case. T3 reads
# the variable at launch, so it applies after T3 restarts.
if $nu.os-info.name != windows {
    return
}

let want = ($nu.current-exe | str replace --all '/' '\')
let r = (do -i { ^reg query 'HKCU\Environment' /v T3CODE_TERMINAL_SHELL } | complete)
let have = if $r.exit_code == 0 {
    $r.stdout | parse --regex 'REG_(?:EXPAND_)?SZ\s+(?<v>.*)' | get -o v.0 | default '' | str trim
} else { '' }
if $have == $want {
    print $'(ansi black)Unchanged(ansi reset) T3CODE_TERMINAL_SHELL'
    return
}
^reg add 'HKCU\Environment' /v T3CODE_TERMINAL_SHELL /t REG_SZ /d $want /f | ignore
print $'     (ansi blue)Updated(ansi reset) T3CODE_TERMINAL_SHELL = ($want); restart T3 Code'
