#!/usr/bin/env nu
# Rex (Windows preview) setup, carrying over what macOS Rex and Windows
# Terminal already use: the shared init.lua keybindings, Nushell as the shell,
# IosevkaTerm Nerd Font 12 and the Nord palette. init.lua is COPIED from the nix
# tree (symlinks need elevation on Windows). Font, shell and palette live in the
# client's config.ini, which Rex marks "not intended to be hand-edited and will
# be going away soon" (2026-11-19) in favour of server-side lua + JSON overlays;
# only the keys below are rewritten in place, so its comments and every other
# setting survive.

if $nu.os-info.name != windows { return }

let nix = ($nu.home-dir | path join '.dotfiles' 'nix' 'home' 'configs')
let app = ($env.LOCALAPPDATA | path join 'Superlogical' 'Rex')
let ini = ($app | path join 'config.ini')
if not ($ini | path exists) {
    print $'(ansi black)Skipped(ansi reset) Rex config not found at ($ini)'
    return
}

# Server config: %AppData%\rex\init.lua (`rex config --help`).
let lua_dir = ($env.APPDATA | path join 'rex')
mkdir $lua_dir
cp --force ($nix | path join 'rex' 'init.lua') ($lua_dir | path join 'init.lua')
print $'     (ansi blue)Copied(ansi reset) ($lua_dir)\init.lua'
let rex = ($app | path join 'rex.com')
if ($rex | path exists) { do -i { ^$rex --autostart=false config reload | complete | ignore } }

# Same colors as xpkg/configs/terminal/install.nu (arcticicestudio/nord-windows-terminal).
let palettes = ($app | path join 'palettes')
mkdir $palettes
[
    'name                          = "Nord"'
    'background                    = #2E3440'
    'foreground                    = #D8DEE9'
    'cursor                        = #D8DEE9'
    'cursor_text                   = #2E3440'
    'terminal_selection_background = #434C5E'
    'colors                        = [#3B4252, #BF616A, #A3BE8C, #EBCB8B, #81A1C1, #B48EAD, #88C0D0, #E5E9F0, #4C566A, #BF616A, #A3BE8C, #EBCB8B, #81A1C1, #B48EAD, #8FBCBB, #ECEFF4]'
] | str join "\n" | save -f ($palettes | path join 'nord.ini')

# Global-section keys only (before the first [section] line).
let wanted = {
    font_family: 'IosevkaTerm Nerd Font'
    font_size: '12'
    default_shell: 'nu'  # the [shells.nu] id below
    theme: 'dark'
    dark_theme_color_palette: 'nord'
    tab_placement: 'left'  # vertical tabs; above | left | right | below
}

let before = (open --raw $ini)
let lines = ($before | lines)
let first_section = ($lines | enumerate | where {|l| $l.item =~ '^\s*\[' } | get -o 0.index | default ($lines | length))
mut out = []
mut seen = []
for row in ($lines | enumerate) {
    let key = ($row.item | parse --regex '^\s*(?<k>[A-Za-z_]+)\s*=' | get -o 0.k)
    if ($row.index < $first_section) and ($key != null) and ($key in ($wanted | columns)) {
        $out = ($out | append $'($key) = ($wanted | get $key)')
        $seen = ($seen | append $key)
    } else {
        $out = ($out | append $row.item)
    }
}
let missing = ($wanted | columns | where {|k| $k not-in $seen } | each {|k| $'($k) = ($wanted | get $k)' })
mut new = ($missing | append $out | str join "\n") + "\n"

# default_shell takes a [shells.<id>] id or a command. A bare `nu` left the
# panes on powershell, so register nu.exe by absolute path as its own shell,
# which also lists it under Open New Tab.
if not ($lines | any {|l| $l =~ '^\s*\[shells\.nu\]' }) {
    let exe = ($nu.current-exe | str replace --all '/' '\')
    let cmd = if ($exe =~ ' ') { $'"($exe)"' } else { $exe }
    $new = $new + $"\n[shells.nu]\nname    = Nushell\ncommand = ($cmd)\n"
}

if ($new | str trim) == ($before | str trim) {
    print $'(ansi black)Unchanged(ansi reset) ($ini)'
    return
}
let bak = $'($ini).bak'
if not ($bak | path exists) { cp $ini $bak }
$new | save -f $ini
print $'     (ansi blue)Updated(ansi reset) ($ini)'
