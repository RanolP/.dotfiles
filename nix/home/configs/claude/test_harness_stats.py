#!/usr/bin/env python3
# Regression caught: a tool_result entry, a compaction summary replay, or an injected
# "<..." message starting a new turn (inflating n_turns and shrinking turn_seconds),
# and an Agent call or closing question being missed in the turn it belongs to.
import importlib.util
import json
import os
import tempfile

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("harness_stats", os.path.join(here, "harness-stats.py"))
hs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hs)


def user(ts, content, **kw):
    return dict(type="user", timestamp=ts, message=dict(content=content), **kw)


def asst(ts, *blocks):
    return dict(type="assistant", timestamp=ts, message=dict(content=list(blocks)))


text = lambda s: dict(type="text", text=s)
tool = lambda n: dict(type="tool_use", name=n)
# 2026-11-26T15:00Z is 2026-11-27 00:00 KST
T = lambda s: "2026-11-27T01:%s.000Z" % s
entries = [
    user(T("00:00"), "do the thing"),
    asst(T("00:05"), tool("Read"), tool("Agent")),
    user(T("00:06"), [dict(type="tool_result", content="x")]),
    user(T("00:07"), "summary replay", isCompactSummary=True),
    user(T("00:08"), "<system-reminder>x</system-reminder>"),
    asst(T("00:10"), text("done?")),
    user(T("01:00"), "왜 이렇게 했어?"),
    asst(T("01:20"), text("fixed")),
    asst(T("01:30"), text("side"), ) | dict(isSidechain=True),
]
with tempfile.TemporaryDirectory() as root:
    os.makedirs(os.path.join(root, "proj"))
    with open(os.path.join(root, "proj", "abcdef12.jsonl"), "w") as f:
        for e in entries:
            f.write(json.dumps(e, ensure_ascii=False) + "\n")
    hs.PROJECTS = root
    turns, msgs = hs.read_sessions("2026-11-27", "2026-11-27")

assert len(turns) == 2, turns
assert [t["dur"] for t in turns] == [10, 20], turns
assert turns[0]["agent"] and turns[0]["tools"] == 2 and turns[0]["endq"], turns[0]
assert not turns[1]["agent"] and turns[1]["tools"] == 0 and not turns[1]["endq"], turns[1]
assert [m["text"] for m in msgs] == ["do the thing", "왜 이렇게 했어?"], msgs
assert msgs[1]["prev"] == "done?", msgs[1]
assert hs.turn_metrics(turns)["n_turns"] == 2
print("ok")
