#!/usr/bin/env nu

# Windows counterpart of launchd.agents.executor and executor-apply in
# nix/home/darwin/default.nix: one local Executor server (http://127.0.0.1:4312,
# data in ~/.executor/v2/cli) holds and refreshes every upstream MCP OAuth
# login, and the declared apps are applied to it. The binary is the mise pin
# "http:executor" in xpkg/configs/mise/config.toml.
if $nu.os-info.name != windows {
    return
}
use ~/.dotfiles/xpkg/utils/@windows/bootstrap.nu [run-unelevated]

let home = $nu.home-dir
let configs = ($home | path join '.dotfiles' 'nix' 'home' 'configs' 'executor')
let state = ($home | path join '.local' 'state' 'executor')

# The elevated rebuild's PATH has no mise install dirs, so ask mise first.
def resolve [tool: string] {
    let r = (do -i { ^mise which $tool } | complete)
    if $r.exit_code == 0 { $r.stdout | str trim } else { which $tool | get -o 0.path }
}
let exe = (resolve executor | path expand)
let conhost = ($env.SystemRoot | path join 'System32' 'conhost.exe')

# Start at sign-in. `conhost --headless` runs the console binary with no
# window. `serve --service` registers in server.json, which the CLI, apply.py
# and the headersHelper read; it exits 0 when a server already holds the data
# directory. The value embeds mise's versioned install path, so it is rewritten
# on every run: a version bump changes it.
let autostart = $'"($conhost)" --headless "($exe)" serve --service'
^reg add 'HKCU\Software\Microsoft\Windows\CurrentVersion\Run' /v Executor /t REG_SZ /d $autostart /f | ignore
print $"     (ansi blue)Autostart(ansi reset) ($autostart)"

def answers [] {
    (try { http get --full --allow-errors --max-time 3sec 'http://127.0.0.1:4312/api/service' | get status } catch { 0 }) == 200
}

# Start it now when nothing answers, out of the rebuild's admin token and
# detached from this unit's output pipe (espanso precedent). A server already
# running, even an older version after a bump, keeps the data directory until
# sign-out; the new Run value takes over at the next sign-in.
if not (answers) {
    print $"     (ansi blue)Start(ansi reset) executor serve --service"
    let ps = $"Start-Process -WindowStyle Hidden -FilePath '($conhost)' -ArgumentList '--headless','\"($exe)\"','serve','--service'"
    run-unelevated powershell -NoProfile -Command $ps | complete | ignore
}

# apply.py waits for the server, adds missing apps and redeploys changed source
# apps, never deletes. Its log goes to the unit's output and apply.log.
mkdir $state
let python = (resolve python)
let r = (^$python -I ($configs | path join 'apply.py') $exe ($configs | path join 'apps.json') ($home | path join '.claude-personal' 'executor-apps.json') o+e>| complete)
$r.stdout | save --append ($state | path join 'apply.log')
print ($r.stdout | str trim --right)
if $r.exit_code != 0 {
    print -e $"(ansi red)!!(ansi reset) apply.py exit ($r.exit_code); see ($state | path join 'apply.log')"
    exit 1
}
