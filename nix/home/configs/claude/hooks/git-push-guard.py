#!/usr/bin/env python3
"""PreToolUse guard: allow `git push` only to claude/* branches, deny all else.

Static deny/allow glob rules cannot express "deny push EXCEPT claude/*" because
deny always wins over allow regardless of specificity. So the blanket
`Bash(git push*)` deny is removed from settings.json and this hook enforces the
policy at runtime instead.

Only the git `push` SUBCOMMAND is guarded -- the first non-option token after
`git` must be `push`. Commands like `git stash push` are a different subcommand
and are left alone.

Parsing is a single-pass, O(n) shell-ish tokenizer (see `parse_segments`). It is
quote-aware, so an operator inside quotes (e.g. the `|` in `"$(a | b)"`) never
splits a segment, and it never backtracks -- an earlier regex-based version
(`OPERATOR_RE` split + `PUSH_CMD_RE` fallback) could ReDoS for minutes on long
commands whose quoted text contained a shell operator, hanging every Bash call.

A push the user ordered to another branch goes through on a recorded approval:
the deny reason carries the exact JSON to write, naming the repo, branch and
commit plus the user's message. The guard then looks that message up in the
session transcript, so an approval that quotes words the user never sent is
refused. Whether the words order this push stays the agent's judgment.

Fail-safe: anything we cannot confidently prove targets claude/* exclusively is
denied. Some exotic push forms are therefore blocked by design.
"""
import hashlib
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from command_cwd import fold_leading_cd

data = json.load(sys.stdin)
cmd = data.get("tool_input", {}).get("command", "")
cwd, cmd = fold_leading_cd(cmd, data.get("cwd") or os.getcwd())

# git global options that consume the following token as their argument.
GLOBAL_OPT_WITH_ARG = {"-C", "-c", "--namespace", "--git-dir", "--work-tree",
                       "--exec-path", "--config-env"}


def bypass_enabled(start):
    """True if a `.nanno-workers.json` with `"git_push_guard_bypass": true` sits
    at or above `start` (nearest wins). The file is globally gitignored, so it
    lives per-worktree and never gets committed. Fail-closed: a missing,
    unreadable, or malformed config never enables the bypass.
    """
    d = os.path.abspath(start or ".")
    while True:
        try:
            with open(os.path.join(d, ".nanno-workers.json")) as fh:
                cfg = json.load(fh)
            if isinstance(cfg, dict) and cfg.get("git_push_guard_bypass") is True:
                return True
        except (OSError, ValueError):
            pass
        parent = os.path.dirname(d)
        if parent == d:
            return False
        d = parent


def push_target_dir(toks, idx, cwd):
    """Directory the push actually operates on, which is what the bypass is read from.

    `git -C <path> push` pushes the repo at <path>, so the shell's cwd says
    nothing about which repo is being published. Reading the bypass from cwd let
    a `.nanno-workers.json` in ~/.dotfiles authorise a `main` push into an
    unrelated repo, and blocked a dotfiles push issued from anywhere else.
    Multiple `-C` options compose relatively, as in git itself; `--git-dir` and
    `--work-tree` count too, and a `.git` directory still resolves because
    `bypass_enabled` walks upward.
    """
    d = os.path.abspath(cwd or ".")
    i = 0
    while i < len(toks) and is_env_assign(toks[i]):
        i += 1
    i += 1  # the `git` token itself
    while i < idx:
        t = toks[i]
        if t in ("-C", "--git-dir", "--work-tree"):
            if i + 1 < idx:
                d = os.path.abspath(os.path.join(d, toks[i + 1]))
            i += 2
            continue
        if t.startswith(("--git-dir=", "--work-tree=")):
            d = os.path.abspath(os.path.join(d, t.split("=", 1)[1]))
            i += 1
            continue
        if t in GLOBAL_OPT_WITH_ARG:
            i += 2
            continue
        i += 1
    return d


def decide(decision, reason):
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": decision,
            "permissionDecisionReason": reason,
        }
    }))
    sys.exit(0)


def _is_name_char(ch):
    return ch == "_" or ("a" <= ch <= "z") or ("A" <= ch <= "Z") or ("0" <= ch <= "9")


def is_env_assign(tok):
    """True for a leading `NAME=value` shell env assignment (ASCII NAME)."""
    eq = tok.find("=")
    if eq <= 0:
        return False
    first = tok[0]
    if not (first == "_" or ("a" <= first <= "z") or ("A" <= first <= "Z")):
        return False
    return all(_is_name_char(c) for c in tok[:eq])


def parse_segments(command):
    """Single-pass, O(n) split of a shell command into operator-separated
    segments of whitespace-separated tokens.

    Walks the string once, tracking quote/backslash state so the control
    operators `&& || ; & |` split a segment ONLY when they appear outside
    quotes. Quote characters are consumed (tokens hold the unquoted value, like
    `shlex.split`). Never backtracks, so it cannot ReDoS.

    Returns (segments, is_compound) where each segment is a dict
    {"tokens": [...], "parse_error": bool}; parse_error marks an unterminated
    quote so the caller can fail safe.
    """
    segments = []
    tokens = []
    tok = []
    tok_started = False
    seg_error = False
    op_seen = False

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

    i, n = 0, len(command)
    while i < n:
        c = command[i]
        if c == "'":
            tok_started = True
            i += 1
            while i < n and command[i] != "'":
                tok.append(command[i])
                i += 1
            if i >= n:
                seg_error = True  # unterminated single quote
            else:
                i += 1  # closing '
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
                seg_error = True  # unterminated double quote
            else:
                i += 1  # closing "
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
        if c in " \t\n\r":
            flush_token()
            i += 1
            continue
        if command[i:i + 2] in ("&&", "||"):
            op_seen = True
            flush_segment()
            i += 2
            continue
        if c in (";", "&", "|"):
            op_seen = True
            flush_segment()
            i += 1
            continue
        tok_started = True
        tok.append(c)
        i += 1

    flush_segment()
    return segments, op_seen


def git_subcommand(toks):
    """Return (subcommand, index) for a git invocation, else (None, None).

    Skips leading `VAR=val` env assignments and any git global options so that
    `git -C path push` resolves to `push`, while `git stash push` resolves to
    `stash`.
    """
    i = 0
    while i < len(toks) and is_env_assign(toks[i]):
        i += 1
    if i >= len(toks) or toks[i].rsplit("/", 1)[-1] != "git":
        return None, None
    i += 1
    while i < len(toks):
        t = toks[i]
        if t in GLOBAL_OPT_WITH_ARG:
            i += 2
            continue
        if t.startswith("-"):
            i += 1
            continue
        return t, i
    return None, None


segments, is_compound = parse_segments(cmd)

push_segments = []
for seg in segments:
    sub, idx = git_subcommand(seg["tokens"])
    if sub == "push":
        if seg["parse_error"]:
            decide("deny", "Push blocked: command could not be parsed safely.")
        push_segments.append((seg["tokens"], idx))

# No git push subcommand anywhere -> no opinion, let normal permission flow run.
if not push_segments:
    sys.exit(0)

toks, idx = push_segments[0]
target_dir = push_target_dir(toks, idx, cwd)

# Escape hatch: a .nanno-workers.json opting in bypasses every push restriction.
# Evaluated at the repo being pushed, never at the shell's cwd.
if bypass_enabled(target_dir):
    decide("allow", "Push guard bypassed via .nanno-workers.json "
                    "(git_push_guard_bypass) at %s." % target_dir)

# A push mixed into a compound command is hard to reason about.
if is_compound:
    decide("deny", "Run git push as a standalone command (no &&/||/;/| chaining).")

args = toks[idx + 1:]
positionals = [t for t in args if not t.startswith("-")]

if not positionals:
    decide("deny", "Bare 'git push' targets the current upstream; specify origin claude/<branch>.")

# Standard form: git push <remote> <refspec...>
refspecs = positionals[1:]
if not refspecs:
    decide("deny", "Specify an explicit claude/<branch> refspec to push.")


def dest(refspec):
    return refspec.split(":", 1)[1] if ":" in refspec else refspec


APPROVALS = os.path.expanduser("~/.local/state/claude/push-approvals")


def user_messages(transcript):
    """{text: row uuid} for every message the user typed in this session.

    Compaction summaries, task notifications and subagent prompts are also stored
    as user rows, and T3 Code sends its own notices as ordinary prompts, which
    only their text tells apart.
    """
    found = {}
    try:
        with open(transcript, encoding="utf-8") as fh:
            for line in fh:
                if '"user"' not in line and '"queued_command"' not in line:
                    continue
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if any(row.get(k) for k in ("isMeta", "isCompactSummary", "isSidechain")):
                    continue
                if row.get("type") == "user" and row.get("promptSource") not in (None, "system"):
                    content = (row.get("message") or {}).get("content")
                elif (row.get("attachment") or {}).get("type") == "queued_command":
                    if row["attachment"].get("commandMode") != "prompt":
                        continue
                    content = row["attachment"].get("prompt")
                else:
                    continue
                if isinstance(content, list):
                    content = "\n".join(b.get("text", "") for b in content if b.get("type") == "text")
                text = " ".join((content or "").split())
                if text and text != "Tool loaded." and not text.startswith("Update on pull request #"):
                    found[text] = row.get("uuid") or ""
    except (OSError, TypeError):
        pass
    return found


def decide_by_approval(refused):
    """Allow the refused push when the user's order for it is on file, else say how to file it."""
    src, _, branch = refspecs[0].partition(":")
    branch = (branch or src).removeprefix("refs/heads/")
    options = [t for t in args if t.startswith("-") and t not in ("-u", "--set-upstream")]
    # Env assignments and options such as --git-dir or -c can point the push at a
    # repo or remote other than the one checked here; only `-C <path>` is resolved.
    plain_git = toks[0] == "git" and all(t == "-C" for t in toks[1:idx:2]) and idx % 2 == 1
    if (options or len(refspecs) != 1 or not src or src.startswith("+")
            or branch in ("HEAD", "@") or not plain_git):
        decide("deny", refused + "\nTo push there on the user's order, use the plain form "
                       "`git push <remote> <branch>`: one branch, no other options.")
    messages = user_messages(data.get("transcript_path"))
    if not messages:
        decide("deny", refused)

    def git(*argv):
        try:
            p = subprocess.run(["git", "-C", target_dir, *argv], capture_output=True, text=True, timeout=15)
        except (OSError, subprocess.SubprocessError):
            return ""
        return p.stdout.strip() if p.returncode == 0 else ""

    repo = git("rev-parse", "--path-format=absolute", "--git-common-dir")
    commit = git("rev-parse", "--verify", "--quiet", src + "^{commit}")
    if not repo or not commit:
        decide("deny", refused)

    wanted = {"repo": repo, "remote": positionals[0], "branch": branch, "commit": commit}
    path = os.path.join(APPROVALS, commit[:12] + ".json")
    try:
        with open(path, encoding="utf-8") as fh:
            approval = json.load(fh)
        message = " ".join(approval["user_message"].split())
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        approval, message = {}, ""

    problem = ""
    if approval:
        differs = [k for k in wanted if approval.get(k) != wanted[k]]
        if differs:
            problem = "The approval on file names a different " + ", ".join(differs) + "."
        elif message not in messages:
            problem = "The user_message on file is not a message the user sent in this session."
        else:
            key = "\0".join((messages[message], repo, positionals[0], branch))
            spent = os.path.join(APPROVALS, "spent", hashlib.sha256(key.encode()).hexdigest())
            try:
                os.makedirs(os.path.dirname(spent), exist_ok=True)
                with open(spent, "a+", encoding="utf-8") as fh:
                    fh.seek(0)
                    used = fh.read()
                    if not used:
                        fh.write(commit)
            except OSError as exc:
                decide("deny", "%s The approval could not be recorded: %s" % (refused, exc))
            if used in ("", commit):
                decide("allow", "Push of %s to %s approved by the user: %s" % (commit[:12], branch, message))
            problem = "That message already approved pushing %s here; a new commit needs a new order." % used[:12]

    decide("deny", "\n".join(filter(None, (
        refused,
        problem,
        "If the user ordered this push to %s, write their order to %s and run the same command again:" % (branch, path),
        json.dumps({**wanted, "user_message": "<the user's whole message, verbatim>"}, ensure_ascii=False, indent=2),
        "The approval covers this commit only. If no message of theirs orders it, ask them first.",
    ))))


bad = [r for r in refspecs if not dest(r).startswith("claude/")]
if bad:
    decide_by_approval("Only claude/* branches may be pushed. Offending refspec(s): " + ", ".join(bad))

# `claude/local-dev` clears the claude/* test but must never be published. It is
# the local checkpoint stack -- a stash replacement that holds a stack instead of
# a pile -- and it is rewritten freely precisely because nothing downstream reads
# it. One push would make that rewriting a history rewrite, so the name is denied
# here even though the prefix rule above admits it.
LOCAL_ONLY = "claude/local-dev"
local_only = [
    r for r in refspecs
    if dest(r) == LOCAL_ONLY or dest(r).startswith(LOCAL_ONLY + "/")
]
if local_only:
    decide("deny", "claude/local-dev is the local checkpoint stack and stays on this "
                   "machine. Publish a rebuilt stack on a claude/<topic> branch instead. "
                   "Offending refspec(s): " + ", ".join(local_only))


SHA_IN_TEXT = re.compile(r"\b[0-9a-f]{7,40}\b")


def body_sha_drift(cwd, branch):
    """Reminder text when the open PR's body names commits the branch no longer has.

    A PR body whose changelog items are keyed by commit sha goes stale the moment
    the stack is rebased, and a body pointing at a dead hash is worse than one
    with no hash at all. This never denies: refreshing those hashes on every push
    is standing policy and needs no approval, so the guard only makes the delta
    visible. Fails silent on anything odd.
    """
    def run(argv):
        return subprocess.run(argv, capture_output=True, text=True, timeout=15, cwd=cwd)

    try:
        p = run(["gh", "pr", "view", branch, "--json", "body,number,baseRefName"])
        if p.returncode:
            return ""
        pr = json.loads(p.stdout)
        body, base = pr.get("body") or "", pr.get("baseRefName") or ""
        if not body or not base:
            return ""
        q = run(["git", "log", "--format=%H", "origin/%s..%s" % (base, branch)])
        if q.returncode:
            return ""
        commits = q.stdout.split()
    except (OSError, ValueError, subprocess.SubprocessError):
        return ""

    named = set(SHA_IN_TEXT.findall(body))
    if not named or not commits:
        return ""
    stale = sorted(s for s in named if not any(c.startswith(s) for c in commits))
    unlisted = [c[:9] for c in commits if not any(c.startswith(s) for s in named)]
    if not stale and not unlisted:
        return ""
    lines = ["PR #%s body drift — refresh it after this push:" % pr.get("number")]
    if stale:
        lines.append("  named in the body but not on the branch: " + ", ".join(stale[:8]))
    if unlisted:
        lines.append("  on the branch but not named in the body: " + ", ".join(unlisted[:8]))
    return "\n".join(lines)


note = body_sha_drift(data.get("cwd") or os.getcwd(), dest(refspecs[0]))
decide("allow", "Push to claude/* branch permitted." + ("\n\n" + note if note else ""))
