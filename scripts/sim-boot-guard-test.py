#!/usr/bin/env python3
"""Semantics test for sim-boot-guard.py.

The guard denies an `agent-device` call that would boot an iOS simulator or an
Android emulator (`boot`, a call with no --udid/--serial/--device, or a selector
naming a simulator or AVD that is not running), and the same for the
`device_open` MCP tool. Simulator, AVD and adb lookups are injected through
fixture files, so the test needs no Xcode or Android SDK.

Usage: sim-boot-guard-test.py   (exit 0 when every case passes)
"""

import json
import os
import subprocess
import sys
import tempfile

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    "..", "nix", "home", "configs", "claude", "hooks", "sim-boot-guard.py")

BOOTED = "AAAAAAAA-1111-2222-3333-444444444444"
COLD = "BBBBBBBB-1111-2222-3333-444444444444"
SIMS = {"devices": {"com.apple.CoreSimulator.SimRuntime.iOS-18-0": [
    {"udid": BOOTED, "name": "iPhone Warm", "state": "Booted"},
    {"udid": COLD, "name": "iPhone Cold", "state": "Shutdown"},
    {"udid": "CCCCCCCC-1111-2222-3333-444444444444", "name": "iPhone Twin", "state": "Shutdown"},
    {"udid": "DDDDDDDD-1111-2222-3333-444444444444", "name": "iPhone Twin", "state": "Booted"},
]}}

TMP = tempfile.mkdtemp()


def fixture(name, text):
    path = os.path.join(TMP, name)
    with open(path, "w") as f:
        f.write(text)
    return path


def env(adb_text):
    return dict(os.environ,
                SIM_BOOT_GUARD_SIMCTL_JSON=fixture("simctl.json", json.dumps(SIMS)),
                SIM_BOOT_GUARD_AVDS=fixture("avds.txt", "Pixel_8\n"),
                SIM_BOOT_GUARD_ADB=fixture("adb.txt", adb_text))


NO_EMU = "List of devices attached\nR3CW30C2LLV device usb:1 product:x\n"
EMU_UP = "List of devices attached\nemulator-5554 device product:sdk\n"


def invoke(stdin, adb=NO_EMU):
    trace = os.path.join(TMP, "trace.txt")
    open(trace, "w").close()
    e = env(adb)
    e["SIM_BOOT_GUARD_TRACE"] = trace
    p = subprocess.run([sys.executable, HOOK], text=True, capture_output=True, timeout=30,
                       input=stdin, env=e)
    with open(trace) as f:
        lookups = f.read().split()
    if p.returncode != 0:
        return "error(%d): %s" % (p.returncode, p.stderr.strip()[-200:]), "", lookups
    if not p.stdout.strip():
        return "passthrough", "", lookups
    out = json.loads(p.stdout)["hookSpecificOutput"]
    return out["permissionDecision"], out["permissionDecisionReason"], lookups


def bash(cmd, adb=NO_EMU):
    return invoke(json.dumps({"tool_name": "Bash", "cwd": "/repo",
                              "tool_input": {"command": cmd}}), adb)


def device_open(id_):
    return invoke(json.dumps({"tool_name": "mcp__t3-code__device_open",
                              "tool_input": {"hostId": "local", "id": id_}}))


AD = "agent-device"
CASES = [
    ("boot", AD + " boot", "deny"),
    ("boot with selector", "%s boot --udid %s" % (AD, BOOTED), "deny"),
    ("open no selector", AD + " open com.example.app --platform ios", "deny"),
    ("snapshot no selector", AD + " snapshot", "deny"),
    ("npx open no selector", "npx agent-device open com.example.app", "deny"),
    ("env prefix no selector", "X=1 agent-device open com.example.app", "deny"),
    ("after &&", "pnpm build && agent-device open com.example.app", "deny"),
    ("shutdown not exempt", AD + " shutdown", "deny"),
    ("udid shutdown sim", "%s open com.example.app --udid %s" % (AD, COLD), "deny"),
    ("udid= shutdown sim", "%s open com.example.app --udid=%s" % (AD, COLD), "deny"),
    ("device name, all cold", "%s open app --device 'iPhone Cold'" % AD, "deny"),
    ("avd not running", AD + " open app --device Pixel_8", "deny"),
    ("devices", AD + " devices", "passthrough"),
    ("help", AD + " help open", "passthrough"),
    ("--help", AD + " open --help", "passthrough"),
    ("--version", AD + " --version", "passthrough"),
    ("no subcommand", AD, "passthrough"),
    ("device status", AD + " device status", "passthrough"),
    ("session list", AD + " session list", "passthrough"),
    ("udid booted sim", "%s open com.example.app --udid %s" % (AD, BOOTED), "passthrough"),
    ("udid= booted sim", "%s open com.example.app --udid=%s" % (AD, BOOTED), "passthrough"),
    ("device name, one booted", "%s open app --device 'iPhone Twin'" % AD, "passthrough"),
    ("serial physical", AD + " open com.example.app --serial R3CW30C2LLV", "passthrough"),
    ("serial= physical", AD + " snapshot --serial=R3CW30C2LLV", "passthrough"),
    ("unknown id", AD + " open app --udid 00008110-000A1B2C3D4E5F6A", "passthrough"),
    ("quoted text", "echo 'agent-device open app'", "passthrough"),
    ("not agent-device", "git status", "passthrough"),
    ("unterminated quote", "agent-device open 'x", "passthrough"),
    ("empty", "", "passthrough"),
]


def main():
    failures = 0
    total = 0

    def report(name, ok, detail=""):
        nonlocal failures, total
        total += 1
        failures += not ok
        print("%s  %-28s %s" % ("ok  " if ok else "FAIL", name, detail))

    for name, cmd, want in CASES:
        got, _, _ = bash(cmd)
        report(name, got == want, "want=%-11s got=%s" % (want, got))

    got, _, _ = bash(AD + " open app --device Pixel_8", adb=EMU_UP)
    report("avd with emulator up", got == "passthrough", "want=passthrough got=" + got)

    got, _, _ = device_open(COLD)
    report("device_open cold sim", got == "deny", "want=deny got=" + got)
    got, _, _ = device_open("Pixel_8")
    report("device_open cold avd", got == "deny", "want=deny got=" + got)
    got, _, _ = device_open(BOOTED)
    report("device_open booted sim", got == "passthrough", "want=passthrough got=" + got)
    got, _, _ = device_open("R3CW30C2LLV")
    report("device_open physical", got == "passthrough", "want=passthrough got=" + got)

    for name, text in (("garbage json", "{not json"), ("json list", "[1]"), ("empty stdin", "")):
        got, _, _ = invoke(text)
        report("fail open: " + name, got == "passthrough", "got=" + got)

    _, _, lookups = bash("git status && echo hi")
    report("no lookup off agent-device", lookups == [], "lookups=%s" % lookups)
    _, _, lookups = bash(AD + " open app")
    report("no lookup without selector", lookups == [], "lookups=%s" % lookups)

    _, text, _ = bash("%s open app --udid %s" % (AD, COLD))
    report("reason hands back the command block", "```sh\nagent-device open app --udid " + COLD in text)
    _, text, _ = bash(AD + " open app")
    report("reason says to run devices", "agent-device devices" in text)

    print("%d/%d passed" % (total - failures, total))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
