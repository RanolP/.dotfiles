#!/usr/bin/env python3
"""Semantics test for git-push-guard.py: the bypass is read at the PUSH TARGET.

`git -C <path> push` publishes the repo at <path>, so the shell's cwd says
nothing about which repo is being pushed. When the guard read
`.nanno-workers.json` from cwd, a bypass file in one checkout authorised a
`main` push into an unrelated repo, and a legitimate `-C ~/.dotfiles push
origin main` issued from elsewhere was denied. These cases pin the target-folder
rule down.

The bypass fixtures are plain temp directories, since the guard only reads
`.nanno-workers.json` off the resolved path. The approval cases use a real repo
and a transcript, with HOME pointed at the temp directory: a push the user
ordered goes through once its approval quotes a message they really sent.

Usage: git-push-guard-test.py   (exit 0 when every case passes)
"""

import json
import os
import subprocess
import sys
import tempfile

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    "..", "nix", "home", "configs", "claude", "hooks", "git-push-guard.py")


def decision(cmd, cwd):
    p = subprocess.run([sys.executable, HOOK], text=True, capture_output=True, timeout=30,
                       input=json.dumps({"tool_name": "Bash", "cwd": cwd,
                                         "tool_input": {"command": cmd}}))
    if p.returncode != 0:
        return "error(%d): %s" % (p.returncode, p.stderr.strip()[-200:])
    if not p.stdout.strip():
        return "passthrough"
    return json.loads(p.stdout)["hookSpecificOutput"]["permissionDecision"]


def run_with_approval(cmd, repo, home, transcript):
    p = subprocess.run([sys.executable, HOOK], text=True, capture_output=True, timeout=30,
                       env={**os.environ, "HOME": home},
                       input=json.dumps({"tool_name": "Bash", "cwd": repo, "transcript_path": transcript,
                                         "tool_input": {"command": cmd}}))
    out = json.loads(p.stdout)["hookSpecificOutput"]
    return out["permissionDecision"], out["permissionDecisionReason"]


def approval_failures(root):
    repo, home = os.path.join(root, "repo"), os.path.join(root, "home")
    transcript = os.path.join(root, "session.jsonl")
    os.makedirs(home)

    def git(*argv):
        return subprocess.run(["git", "-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com",
                               "-c", "commit.gpgsign=false", *argv],
                              check=True, capture_output=True, text=True).stdout.strip()

    def commit(message):
        tree = git("write-tree")
        parent = ["-p", "main"] if git("for-each-ref", "refs/heads/main") else []
        git("update-ref", "refs/heads/main", git("commit-tree", tree, *parent, "-m", message))

    subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True)
    commit("one")

    def user(uuid, text, **extra):
        return {"type": "user", "uuid": uuid, "promptSource": "sdk", "message": {"content": text}, **extra}

    rows = [
        user("u1", "push it to main"),
        user("u2", "summary", isCompactSummary=True),
        user("u3", "meta", isMeta=True),
        user("u4", "sidechain", isSidechain=True),
        user("u5", "task done", promptSource="system"),
        user("u6", "Update on pull request #1: merged"),
        {"type": "user", "uuid": "u7", "message": {"content": [{"type": "tool_result", "content": "tool"}]}},
        {"type": "assistant", "uuid": "u8", "message": {"content": "the \"user\" said go"}},
        {"type": "attachment", "uuid": "u9",
         "attachment": {"type": "queued_command", "commandMode": "prompt", "prompt": "main too\nplease"}},
        {"type": "attachment", "uuid": "u10",
         "attachment": {"type": "queued_command", "commandMode": "task-notification", "prompt": "queued task"}},
    ]
    with open(transcript, "w") as fh:
        fh.write("".join(json.dumps(r) + "\n" for r in rows))

    approvals = os.path.join(home, ".local/state/claude/push-approvals")
    push = "git push origin main"
    failures = 0

    def check(name, want, cmd=push, path=transcript, says=""):
        nonlocal failures
        got, reason = run_with_approval(cmd, repo, home, path)
        ok = got == want and says in reason
        failures += not ok
        print("%s  %-46s want=%s got=%s" % ("ok  " if ok else "FAIL", name, want, got))

    def approve(message, **changes):
        reason = run_with_approval(push, repo, home, transcript)[1]
        form = json.loads(reason[reason.index("{"):reason.rindex("}") + 1])
        os.makedirs(approvals, exist_ok=True)
        with open(os.path.join(approvals, form["commit"][:12] + ".json"), "w") as fh:
            json.dump({**form, "user_message": message, **changes}, fh)

    check("denial says where the approval goes", "deny", says=approvals)
    check("no transcript, no approval", "deny", path=os.path.join(root, "missing"))
    for quote in ("never said", "push it", "summary", "meta", "sidechain", "task done", "tool", "queued task",
                  "Update on pull request #1: merged", 'the "user" said go', ""):
        approve(quote)
        check("refused quote: %s" % quote, "deny")
    for field in ("repo", "remote", "branch", "commit"):
        approve("push it to main", **{field: "other"})
        check("approval for another %s" % field, "deny", says="different " + field)

    approve("push it to main")
    for cmd in ("git push origin +main", "git push origin :main", "git push origin main other",
                "git push --tags origin main", "git push origin HEAD", "git push origin main:release",
                "git push upstream main", "git push origin main && true",
                "GIT_DIR=/x git push origin main", "git -c a=b push origin main"):
        check("approval does not cover: %s" % cmd, "deny", cmd)
    check("approved push", "allow")
    check("approved push from elsewhere", "allow", "git -C %s push origin main" % repo)
    check("retry of the same commit", "allow", "git push -u origin main:refs/heads/main")

    commit("two")
    check("new commit has no approval", "deny")
    approve("push it to main")
    check("a spent order does not cover a new commit", "deny", says="new order")
    approve("main too please")
    check("a queued order covers it", "allow")
    return failures


def main():
    with tempfile.TemporaryDirectory() as root:
        allowed = os.path.join(root, "bypassed")
        plain = os.path.join(root, "plain")
        os.makedirs(os.path.join(allowed, "sub"))
        os.makedirs(os.path.join(plain, ".git"))
        with open(os.path.join(allowed, ".nanno-workers.json"), "w") as fh:
            json.dump({"git_push_guard_bypass": True}, fh)
        with open(os.path.join(plain, ".nanno-workers.json"), "w") as fh:
            json.dump({"git_push_guard_bypass": False}, fh)

        cases = [
            ("bypassed cwd pushes main", "git push origin main", allowed, "allow"),
            ("bypass inherited by subdir", "git push origin main",
             os.path.join(allowed, "sub"), "allow"),
            ("plain cwd cannot push main", "git push origin main", plain, "deny"),
            ("-C into a plain repo is denied from a bypassed cwd",
             "git -C %s push origin main" % plain, allowed, "deny"),
            ("-C into the bypassed repo is allowed from a plain cwd",
             "git -C %s push origin main" % allowed, plain, "allow"),
            ("relative -C resolves against cwd", "git -C sub push origin main", allowed, "allow"),
            ("--git-dir= names the target too",
             "git --git-dir=%s/.git push origin main" % plain, allowed, "deny"),
            ("-c does not swallow the -C path",
             "git -c a=b -C %s push origin main" % plain, allowed, "deny"),
            ("claude/* stays allowed without any bypass",
             "git push origin claude/topic", plain, "allow"),
            ("git stash push is not a push", "git stash push", plain, "passthrough"),
        ]

        failures = 0
        for name, cmd, cwd, want in cases:
            got = decision(cmd, cwd)
            ok = got == want
            failures += not ok
            print("%s  %-46s want=%s got=%s" % ("ok  " if ok else "FAIL", name, want, got))
        failures += approval_failures(root)
        return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
