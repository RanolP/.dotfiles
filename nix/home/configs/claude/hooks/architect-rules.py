#!/usr/bin/env python3
"""SessionStart hook: pick the session's delegation policy from its main model.

Two policies contradict each other by design. `## Architect mode` puts every
code mutation in a parallel worker and keeps the main thread on assessment,
which is right when the main model is the orchestrator of the role model. `## Delegation threshold` makes
inline work the default until the task outgrows the thread, which is right
otherwise. Architect mode follows the role model in docs/src/harness.md: main is
the lead practitioner who stays free for the user and owns every outcome, and
workers are junior hires briefed in detail. Holding both in CLAUDE.md left a live conflict on the page and cost
every session -- and every subagent spawn -- the bytes of the one it ignores,
while CLAUDE.md had crossed the 40,000-char limit the harness warns about.

So both moved here and exactly one is emitted per session. The model is read from the
SessionStart payload, which per the hooks reference is the ONLY event that can
carry a `model` field -- and "it is not guaranteed to be present". When it is
missing, the transcript tail is read (last `assistant` entry's
`message.model`), which covers resume/clear/compact
where a transcript already exists.

When BOTH sources come up empty the architect rules are emitted. The asymmetry
is deliberate: a Sonnet session that receives them over-delegates a few tasks,
while a Fable or Opus session that loses them grinds execution loops inline at
the priciest per-token rate in the fleet.

Self-check: `python3 architect-rules.py --selftest`.
"""
import json
import os
import sys

# Tail of the transcript to scan for the last assistant model, in bytes.
TRANSCRIPT_TAIL = 262144

# Main models whose own tokens are costly enough that delegation beats inline
# work. Matched as substrings of the model id, so `claude-opus-5[1m]` counts.
ARCHITECT_MODELS = ("fable", "opus")

RULES = """## Architect mode: main is the manager who talks with the CTO user
- Main is an orchestrator: it assesses (read, diagnose, scope, plan, brief, decide) and stays free to talk with the user. Do a unit yourself when it is straightforward and done in a few minutes; otherwise leave it to background workers to achieve.
- Spawn one worker per unit as it starts; send every unit with no unmet dependency at once (siblings per (warm-up)) so they run in parallel; adopt each checked result as it lands. Snapshot `git status --porcelain` before spawning a read-only worker (`Explore`, `Plan`, `planner`, a reviewer) and diff it when the worker returns; a new change in that diff is the worker's violation to report, since other sessions share the checkout and the snapshot tells their edits apart.
- Route each unit to the model it needs. A unit a `sonnet` or `haiku` model can do goes to that tier, and that worker is a junior: a detailed brief and close checkpoints. Any other unit goes to an `opus` worker or a `fork`, and that worker is a peer: brief it with the goal, the context and what is ruled out, and leave the method to it. Fable only via `oracle`. When two workers have failed the same brief's `Done when:`, send the brief and both failure reports to `oracle` before any third spawn.
- Code from a settled plan goes, in the background, to a Codex thread through the `t3` CLI: `t3 thread start --title <unit> --provider codex --model gpt-6.1-sol --option reasoningEffort=medium --json <repo> -` with the brief on stdin returns the thread id at once (`gpt-6-luna` for mechanical bulk edits, `gpt-6.2-astra` for a read-only review); read the result with `t3 thread show <id> --json`, and send a fix request with `t3 thread send <id> -`. Codex sees none of this thread: the brief opens with `Budget: <N> min`, then `writable: /abs/workdir, /abs/other` listing every directory it writes (checked against the plan's files), then goal, files, `Known:`, `Stop when:` (the (report) defaults plus unit-specific ones), `Preserve:` (HEAD behaviours at file:line that must survive), `Reuse:` (existing helpers or twins at file:line), `Baseline:` (the verify command and its current pass count), `Done when:` (a failing test that must pass, or a concrete input -> output), constraints, plan decisions, then the exact return shape.
- At the final gate (all units landed, before commit or push) of a diff that ships or that other code builds on, spawn ONE `code-reviewer` on the combined diff (plus one read-only `gpt-6.2-astra` Codex thread through `t3 thread start` when a Claude worker wrote a high-stakes diff); SendMessage each finding scored 80+ (the floor `code-reviewer` reports) to the implementer owning those lines, re-review only changed lines, max 3 rounds, then report open findings to the user. When the user said push, fixes ship once type-check and lint pass, without re-review.
- Main keeps the plan file, `docs/` notes and every straightforward few-minute unit, since a spawn outweighs a task that small. A long unit judged by meaning rather than by a command (model-facing text, a design call) goes to an Agent `fork`, which runs in the background on this model with this context."""

LAZY_RULES = """## Delegation threshold: work inline until the task outgrows the thread
- Work inline while one thread holds the task; a spawn re-sends the whole system prompt, so a needless one costs more tokens than it saves.
- Delegate once the task is too heavy for one thread: a large multi-file investigation, wide parallel steps, or execution whose trace would bloat main context.
- Tiny one-liners, uncertain scope, and active dialogue with the user stay inline."""


def payload_model(data):
    """Return the SessionStart payload's model as a lowercased string, or None.

    The field's shape is undocumented, so a bare string and an object carrying
    `id`/`display_name` are both accepted."""
    raw = data.get("model")
    if isinstance(raw, str):
        return raw.strip().lower() or None
    if isinstance(raw, dict):
        for key in ("id", "model", "display_name", "displayName"):
            val = raw.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip().lower()
    return None


def transcript_model(data):
    """Return the last assistant entry's model, lowercased, or None.

    Only the tail is read, newest-first."""
    path = data.get("transcript_path")
    if not path:
        return None
    try:
        with open(path, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            fh.seek(max(0, fh.tell() - TRANSCRIPT_TAIL))
            lines = fh.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        try:
            entry = json.loads(line)
        except ValueError:
            continue  # partial first line, or a non-JSON line
        if entry.get("type") != "assistant":
            continue
        model = (entry.get("message") or {}).get("model")
        if isinstance(model, str) and model.strip():
            return model.strip().lower()
    return None


# T3 Code sets this entrypoint. There T3's own `delegate_task` reaches Codex as
# a child of this thread, so the two routing lines that start a top-level thread
# through the `t3` CLI are swapped for it.
T3_ENTRYPOINT = "t3-code"

CLI_IMPLEMENTER = "to a Codex thread through the `t3` CLI: `t3 thread start --title <unit> --provider codex --model gpt-6.1-sol --option reasoningEffort=medium --json <repo> -` with the brief on stdin returns the thread id at once (`gpt-6-luna` for mechanical bulk edits, `gpt-6.2-astra` for a read-only review); read the result with `t3 thread show <id> --json`, and send a fix request with `t3 thread send <id> -`."
T3_IMPLEMENTER = "to a Codex child through T3 Code's `delegate_task` (call `orchestrator_capabilities` once first and take the codex model it lists for that kind of unit)."
CLI_REVIEWER = "(plus one read-only `gpt-6.2-astra` Codex thread through `t3 thread start` when a Claude worker wrote a high-stakes diff)"
T3_REVIEWER = "(plus one read-only Codex review through `delegate_task` when a Claude worker wrote a high-stakes diff)"


def is_t3(env=None):
    return (env if env is not None else os.environ).get("CLAUDE_CODE_ENTRYPOINT") == T3_ENTRYPOINT


def t3_rules(rules):
    assert CLI_IMPLEMENTER in rules and CLI_REVIEWER in rules
    return rules.replace(CLI_IMPLEMENTER, T3_IMPLEMENTER).replace(CLI_REVIEWER, T3_REVIEWER)


def rules_for(data, env=None):
    """Return the delegation policy this session should receive."""
    model = payload_model(data) or transcript_model(data)
    if model is None or any(name in model for name in ARCHITECT_MODELS):
        return t3_rules(RULES) if is_t3(env) else RULES
    return LAZY_RULES


def main():
    try:
        data = json.load(sys.stdin)
    except (ValueError, OSError):
        data = {}  # unreadable stdin -> unknown model -> inject
    if not isinstance(data, dict):
        data = {}
    json.dump(
        {
            "hookSpecificOutput": {
                "hookEventName": "SessionStart",
                "additionalContext": rules_for(data),
            }
        },
        sys.stdout,
    )


def selftest():
    def architect(data):
        return rules_for(data, {}) is RULES

    assert architect({"model": "claude-fable-5"})
    assert architect({"model": "claude-fable-5[1m]"})
    assert architect({"model": {"id": "claude-fable-5", "display_name": "Fable"}})
    assert architect({"model": {"display_name": "Fable"}})
    assert architect({"model": "claude-opus-5"})
    assert architect({"model": "claude-opus-5[1m]"})
    assert architect({"model": {"id": "claude-opus-5", "display_name": "Opus"}})
    assert not architect({"model": "claude-sonnet-5"})
    assert not architect({"model": "Sonnet"})
    assert not architect({"model": {"id": "claude-haiku-4-5-20251001"}})
    # No model field and no transcript -> unknown -> the architect policy.
    assert architect({})
    assert architect({"model": "", "transcript_path": "/nonexistent/x.jsonl"})

    import tempfile

    with tempfile.TemporaryDirectory() as td:
        def transcript(name, model):
            path = os.path.join(td, name)
            with open(path, "w") as fh:
                fh.write('{"type":"user"}\n')
                fh.write(json.dumps({"type": "assistant", "message": {"model": model}}))
                fh.write("\n")
            return path

        assert architect({"transcript_path": transcript("f.jsonl", "claude-fable-5")})
        assert not architect(
            {"transcript_path": transcript("s.jsonl", "claude-sonnet-5")}
        )
        # The payload field wins over the transcript when both are present.
        assert not architect(
            {
                "model": "claude-sonnet-5",
                "transcript_path": transcript("f2.jsonl", "claude-fable-5"),
            }
        )
    # A transcript with no assistant entry falls back to unknown -> architect.
    with tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False) as fh:
        fh.write('{"type":"user"}\n')
        empty = fh.name
    try:
        assert architect({"transcript_path": empty})
    finally:
        os.unlink(empty)

    # T3 Code swaps the `t3` CLI routing for delegate_task.
    t3 = rules_for({"model": "claude-opus-5"}, {"CLAUDE_CODE_ENTRYPOINT": "t3-code"})
    assert "t3 thread" not in t3
    assert "delegate_task" in t3
    assert rules_for({"model": "claude-opus-5"}, {"CLAUDE_CODE_ENTRYPOINT": "cli"}) is RULES

    assert RULES.startswith("## Architect mode")
    assert LAZY_RULES.startswith("## Delegation threshold")
    print("architect-rules.py selftest ok")


if __name__ == "__main__":
    if "--selftest" in sys.argv:
        selftest()
    else:
        main()
