#!/usr/bin/env python3
"""PreToolUse guard: an agent never boots a simulator or emulator, and always
pins the device it drives.

`agent-device open` boots the selected device when it is not running (no env or
config switch turns that off), and its iOS inventory includes shutdown
simulators. A simulator boot lags the user's Mac, so the rule is mechanized.

For every `agent-device` segment of a Bash command (through env assignments,
`nohup`, `npx` and the like):
- `boot` is always denied
- device-less subcommands pass without a selector: help, `--help`, `--version`,
  no subcommand, devices, `device status`, session, daemon, auth, connect,
  connection, disconnect, mcp, proxy, artifacts, web
- every other subcommand (`shutdown` included) needs `--udid`, `--serial` or
  `--device`, in `--flag value` or `--flag=value` form
- a selector naming a simulator that is not Booted, or an Android AVD that is
  not running, is denied

The MCP tool `mcp__t3-code__device_open` is checked the same way on its `id`;
an id that matches no local simulator or AVD (a remote host's device) passes.

Lookups (`xcrun simctl`, `emulator -list-avds`, `adb devices`) run only for an
agent-device segment that carries a selector, with 3s timeouts. They are
injectable for tests: SIM_BOOT_GUARD_SIMCTL_JSON, SIM_BOOT_GUARD_AVDS and
SIM_BOOT_GUARD_ADB name files holding each command's output, and
SIM_BOOT_GUARD_TRACE names a file that gets one line per lookup.

Parsing copies gui-launch-guard.py's single-pass, quote-aware tokenizer. Fail
open, always: this hook runs in front of every Bash call, so an unparseable
payload or any exception allows the call.
"""
import json
import os
import shlex
import subprocess
import sys

WRAPPERS = {"sudo", "command", "env", "nohup", "nice", "time", "doas", "exec", "caffeinate"}
RUNNERS = {"npx", "bunx", "pnpx", "pnpm", "npm", "yarn", "bun"}
SELECTORS = ("--udid", "--serial", "--device")
# Global options whose value is the next token, so it is not the subcommand.
VALUE_FLAGS = {"--platform", "--session", "--state-dir", "--daemon-base-url", "--target", "-p"}
INFO_FLAGS = {"--help", "-h", "--version", "-V"}
DEVICELESS = {"help", "devices", "session", "daemon", "auth", "connect", "connection",
              "disconnect", "mcp", "proxy", "artifacts", "web"}


def _is_name_char(ch):
    return ch == "_" or ("a" <= ch <= "z") or ("A" <= ch <= "Z") or ("0" <= ch <= "9")


def is_env_assign(tok):
    eq = tok.find("=")
    if eq <= 0:
        return False
    first = tok[0]
    if not (first == "_" or ("a" <= first <= "z") or ("A" <= first <= "Z")):
        return False
    return all(_is_name_char(c) for c in tok[:eq])


HEREDOC_WORD_END = " \t\r\n;&|<>()"


def read_heredoc_word(command, i):
    """Read the delimiter after an unquoted `<<` starting at `i`. Returns
    (next index, word, strip_tabs); `<<-` strips leading tabs from the body."""
    n = len(command)
    strip_tabs = i < n and command[i] == "-"
    if strip_tabs:
        i += 1
    while i < n and command[i] in " \t":
        i += 1
    word = []
    while i < n and command[i] not in HEREDOC_WORD_END:
        c = command[i]
        if c in ("'", '"'):
            end = command.find(c, i + 1)
            if end == -1:
                return n, "", strip_tabs
            word.append(command[i + 1:end])
            i = end + 1
        elif c == "\\" and i + 1 < n:
            word.append(command[i + 1])
            i += 2
        else:
            word.append(c)
            i += 1
    return i, "".join(word), strip_tabs


def skip_heredoc_bodies(command, i, heredocs):
    """Skip the body of each pending heredoc, starting at the line after the
    one that opened them, through its delimiter line."""
    n = len(command)
    for word, strip_tabs in heredocs:
        while i < n:
            j = command.find("\n", i)
            line = command[i:j if j != -1 else n]
            i = j + 1 if j != -1 else n
            if (line.lstrip("\t") if strip_tabs else line) == word:
                break
    return i


def parse_segments(command):
    """Split a shell command into operator-separated segments of unquoted
    tokens in one pass. `&& || ; & |` and a newline split only outside
    quotes, and a heredoc body is skipped. A segment
    with an unterminated quote is marked so the caller skips it."""
    segments = []
    tokens = []
    tok = []
    tok_started = False
    seg_error = False

    def flush_token():
        nonlocal tok, tok_started
        if tok_started:
            tokens.append("".join(tok))
        tok = []
        tok_started = False

    def flush_segment():
        nonlocal tokens, seg_error
        flush_token()
        segments.append({"tokens": tokens, "parse_error": seg_error})
        tokens = []
        seg_error = False

    heredocs = []
    i, n = 0, len(command)
    while i < n:
        c = command[i]
        if c == "\n":
            # A newline ends a command like `;`, then any heredoc body follows
            # as data, never as commands.
            flush_segment()
            i = skip_heredoc_bodies(command, i + 1, heredocs)
            heredocs = []
            continue
        if command.startswith("<<", i) and not command.startswith("<<<", i):
            flush_token()
            i, word, strip_tabs = read_heredoc_word(command, i + 2)
            if word:
                heredocs.append((word, strip_tabs))
            continue
        if c == "'":
            tok_started = True
            i += 1
            while i < n and command[i] != "'":
                tok.append(command[i])
                i += 1
            if i >= n:
                seg_error = True
            else:
                i += 1
            continue
        if c == '"':
            tok_started = True
            i += 1
            while i < n and command[i] != '"':
                if command[i] == "\\" and i + 1 < n and command[i + 1] in ('"', "\\", "$", "`"):
                    tok.append(command[i + 1])
                    i += 2
                else:
                    tok.append(command[i])
                    i += 1
            if i >= n:
                seg_error = True
            else:
                i += 1
            continue
        if c == "\\" and command.startswith("\n", i + 1):
            # A line continuation joins the two lines and starts no token.
            i += 2
            continue
        if c == "\\":
            tok_started = True
            if i + 1 < n:
                tok.append(command[i + 1])
                i += 2
            else:
                tok.append(c)
                i += 1
            continue
        if c in " \t\r":
            flush_token()
            i += 1
            continue
        if command[i:i + 2] in ("&&", "||"):
            flush_segment()
            i += 2
            continue
        if c in (";", "&", "|", "(", ")"):
            flush_segment()
            i += 1
            continue
        tok_started = True
        tok.append(c)
        i += 1

    flush_segment()
    return segments


def base(tok):
    return tok.rsplit("/", 1)[-1]


def strip_prefix(toks):
    """Drop env assignments and command wrappers, so `nohup env X=1 open ...` reads as `open ...`."""
    i = 0
    while i < len(toks):
        if is_env_assign(toks[i]):
            i += 1
            continue
        if base(toks[i]) in WRAPPERS:
            i += 1
            while i < len(toks) and toks[i].startswith("-"):
                i += 1
            continue
        break
    return toks[i:]


def agent_device_args(toks):
    """Arguments after `agent-device` when the segment runs it (directly or
    through a package runner), else None."""
    toks = strip_prefix(toks)
    if not toks:
        return None
    if base(toks[0]).split("@", 1)[0] == "agent-device":
        return toks[1:]
    if base(toks[0]) in RUNNERS:
        for i in range(1, min(len(toks), 8)):
            if base(toks[i]).split("@", 1)[0] == "agent-device":
                return toks[i + 1:]
    return None


def selector_value(args):
    """Value of the first --udid/--serial/--device, or None. An empty value
    counts as absent."""
    for i, a in enumerate(args):
        for flag in SELECTORS:
            if a == flag and i + 1 < len(args) and args[i + 1]:
                return args[i + 1]
            if a.startswith(flag + "=") and a[len(flag) + 1:]:
                return a[len(flag) + 1:]
    return None


def subcommand(args):
    """(subcommand, following positional) of an agent-device argument list."""
    pos = []
    skip = False
    for a in args:
        if skip:
            skip = False
            continue
        if a in VALUE_FLAGS or a in SELECTORS:
            skip = True
        elif a.startswith("-"):
            continue
        else:
            pos.append(a)
    return (pos[0] if pos else None), (pos[1] if len(pos) > 1 else None)


def trace(what):
    path = os.environ.get("SIM_BOOT_GUARD_TRACE")
    if path:
        with open(path, "a") as f:
            f.write(what + "\n")


def lookup(env_name, cmd):
    """Output of a device query: a fixture file when the env var is set, else
    the real command. A missing tool or a timeout reads as empty."""
    trace(env_name)
    fixture = os.environ.get(env_name)
    if fixture is not None:
        try:
            with open(fixture) as f:
                return f.read()
        except OSError:
            return ""
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def simulators():
    try:
        data = json.loads(lookup("SIM_BOOT_GUARD_SIMCTL_JSON",
                                 ["xcrun", "simctl", "list", "devices", "-j"]))
    except ValueError:
        return []
    sims = []
    for runtime in (data.get("devices") or {}).values():
        for d in runtime:
            if isinstance(d, dict):
                sims.append(d)
    return sims


def avds():
    return [l.strip() for l in lookup("SIM_BOOT_GUARD_AVDS", ["emulator", "-list-avds"]).splitlines()
            if l.strip() and " " not in l.strip()]


def emulator_running():
    # An emulator's AVD name costs an `adb emu` round trip; any running
    # `emulator-*` serial counts as the AVD being up.
    out = lookup("SIM_BOOT_GUARD_ADB", ["adb", "devices", "-l"])
    return any(l.split()[:2] and l.split()[0].startswith("emulator-") and l.split()[1] == "device"
               for l in out.splitlines())


def cold_device(value):
    """Describe the not-running simulator or AVD that `value` names, else None."""
    sims = simulators()
    by_udid = [s for s in sims if str(s.get("udid", "")).lower() == value.lower()]
    if by_udid:
        s = by_udid[0]
        return None if s.get("state") == "Booted" else \
            "simulator %s (%s) is %s" % (s.get("name"), value, s.get("state"))
    by_name = [s for s in sims if s.get("name") == value]
    if by_name:
        if any(s.get("state") == "Booted" for s in by_name):
            return None
        return "simulator %s is not booted" % value
    if value in avds() and not emulator_running():
        return "Android AVD %s is not running" % value
    return None


def deny(reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": reason,
    }}))


PIN = ("Run `agent-device devices`, then pin the physical device (or a simulator the user "
       "already has running) with `--udid <id>` / `--serial <id>` on every call.")


def cold_reason(line, what):
    return ("`%s` would boot a device: %s. Booting a simulator or emulator lags the user's "
            "machine. Use a physical device instead; if the user truly wants this boot, hand "
            "it back as a code block they run themselves:\n\n```sh\n%s\n```\n\n%s"
            % (line, what, line, PIN))


def check_segment(toks):
    """Deny reason for one segment, or None."""
    args = agent_device_args(toks)
    if args is None:
        return None
    line = shlex.join(toks)
    if any(a in INFO_FLAGS for a in args):
        return None
    sub, nxt = subcommand(args)
    if sub is None or sub in DEVICELESS or (sub == "device" and nxt == "status"):
        return None
    if sub == "boot":
        return ("`%s` boots a simulator or emulator, which lags the user's machine. Agents "
                "never boot one. Use a physical device, or one the user already has "
                "running. %s If the user truly wants a boot, hand it back as a line they "
                "run themselves:\n\n```sh\n%s\n```" % (line, PIN, line))
    value = selector_value(args)
    if value is None:
        return ("`%s` names no device. `agent-device %s` boots whatever it picks when that "
                "device is not running, which lags the user's machine, so every call pins its "
                "device. %s" % (line, sub, PIN))
    what = cold_device(value)
    return cold_reason(line, what) if what else None


def main():
    data = json.load(sys.stdin)
    if not isinstance(data, dict):
        return
    tool_input = data.get("tool_input")
    if not isinstance(tool_input, dict):
        return
    if data.get("tool_name") == "mcp__t3-code__device_open":
        device = tool_input.get("id")
        if isinstance(device, str) and device:
            what = cold_device(device)
            if what:
                deny("device_open of %s would boot it, which lags the user's machine. Open a "
                     "physical device or a simulator the user already has running; to boot "
                     "this one the user runs it themselves. %s" % (what, PIN))
        return
    cmd = tool_input.get("command")
    if not isinstance(cmd, str) or "agent-device" not in cmd:
        return
    for seg in parse_segments(cmd):
        if seg["parse_error"]:
            continue
        reason = check_segment(seg["tokens"])
        if reason:
            deny(reason)
            return


try:
    main()
except SystemExit:
    raise
except BaseException:
    pass
sys.exit(0)
