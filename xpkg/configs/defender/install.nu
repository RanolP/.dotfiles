#!/usr/bin/env nu

# Excludes ~/Projects from Microsoft Defender scans: real-time scanning of
# every file a build, `git` or a package install opens there slows dev work.
# Files under it are no longer scanned, downloaded ones included. Reading and
# writing exclusions both need an elevated shell. Removing a path from this
# list does not remove the exclusion; that takes Remove-MpPreference.
if $nu.os-info.name != windows {
    return
}

let paths = [($nu.home-dir | path join 'Projects')]

# Prints one excluded path per line.
def excluded [] {
    let r = (^powershell -NoProfile -Command '[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-MpPreference -ErrorAction Stop).ExclusionPath' | complete)
    if $r.exit_code != 0 { return [] }
    $r.stdout | lines | str trim | str lowercase
}

let before = (excluded)
mut failed = false
for path in $paths {
    if ($path | str lowercase) in $before {
        print $"(ansi green)==(ansi reset) Defender already excludes ($path)"
        continue
    }
    let r = (with-env { DEFENDER_EXCLUDE: $path } {
        ^powershell -NoProfile -Command 'Add-MpPreference -ExclusionPath $env:DEFENDER_EXCLUDE -ErrorAction Stop' | complete
    })
    # Read back: a policy can drop the change without an error.
    if $r.exit_code == 0 and ($path | str lowercase) in (excluded) {
        print $"(ansi yellow)++(ansi reset) Defender excludes ($path)"
    } else {
        print -e $"(ansi red)!!(ansi reset) Defender: could not exclude ($path): ($r.stderr | str trim)"
        $failed = true
    }
}
if $failed { exit 1 }
