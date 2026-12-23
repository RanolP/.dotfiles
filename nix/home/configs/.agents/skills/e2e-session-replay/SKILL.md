---
name: e2e-session-replay
description: Run a feature you just built end to end on the local machine, for real and once, and publish that run as a private Claude Artifact a person can scrub like a Sentry session replay -- screen playback, a marked timeline, and actions, network, console, server logs and checks synced to it.
when_to_use: When the user wants to see a finished feature working rather than read that it works -- "로컬에서 화면 녹화하며 e2e 해봐", "돌려 보고 아티팩트로 보여줘", "sentry replay처럼 보고 싶어", "show me it working end to end". The run is evidence for a person and is not committed. For a scenario that will be run again or kept as a regression check, use record-replay.
---

# E2E session replay

The deliverable is one real run that a person can rewind. The scripts live in the scratchpad and the repository ends as it started.

## 1. Plan the run

List the steps a user of the feature takes, and for each one the checks that prove it. Include the refusals and the failures as well as the happy path: a missing or altered credential, a value that must not trigger anything, a counterpart that is down and recovers, a limit that is reached. Take the expected values from the spec or the code before the run.

Then choose the key events: the few moments, ten at most, that a viewer needs to judge the result, such as the feature's main effect arriving, a refusal holding, or a recovery after a failure. Preparation such as signing in or pressing a button stays an ordinary event. Write each as one sentence the viewer understands without the code, plus a short observed value: `["저장하면 상대 서버에 도착한다", "저장하고 2초 뒤"]`. The page opens on them, marks them large on the timeline and shows each over the screen as playback passes it.

Everything runs locally against the real build of the feature: real server, real worker processes, a temporary database with invented people. Where an outside system cannot take part, write a small stand-in that behaves as its contract says (verifies the signature, returns the real status codes, can be told to fail). Name every stand-in as a stand-in on the replay page and in the report.

## 2. Prepare the run directory

```bash
<skill dir>/scripts/prepare.sh <scratchpad>/e2e
```

This puts `recorder.mjs`, `view.mjs`, `example.mjs` and the rrweb recorder in the run directory, and the page to publish in its `replay/`. Playwright comes from a project that has it; `example.mjs` and `view.mjs` take that project's directory as their argument. Read `example.mjs` before writing `run.mjs`: it is a complete run with an app, a stand-in, a worker, a masked secret and a refused call.

- Prepare the database first and save login sessions after it; recreating the database invalidates every saved session.
- Drive the app itself as the top page at its real local URL. The recorder follows one tab and cannot see into a cross-origin iframe, so show a stand-in through its `net` events. A page faked with Playwright `page.route` around a localhost iframe also fails with `ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`.
- Bind servers you write to `127.0.0.1`.
- Note the process id of everything you start and the name of every database you create.

## 3. Record every event with its time from the first run

The replay is built from timestamps, and a time that was not recorded cannot be recovered: a first run that kept only a video and a list of results had to be run again. The recorder stamps everything with `Date.now()`, which all processes on one machine share. Leave an event without a recorded time off the timeline.

`createRecorder(page, { rrweb, mask, keep, title })` captures the screen, clicks, inputs, navigation, console and the browser requests whose URL `keep` accepts (default: paths containing `/api/`). Of a browser request it keeps the method, path, status and duration. Call `start()` before the first `goto` and before starting processes you log: the screen recording begins with that page load, and anything reported earlier is dropped. The rest you report:

| Call | Records |
| --- | --- |
| `step(text)` | the start of a step in the plan |
| `check(name, ok, detail, key)` | a check with the observed value; `key` is `[sentence, value]` and marks a key event |
| `request(url, { method, headers, body, src, show })` | a call made outside the browser; `show(response)` returns the `req` and `res` to display, `show: false` records nothing |
| `log(name, stream)` | a process's stdout or stderr, line by line |
| `add("user", { text })` | who uses the page from here on, such as a role or "로그인 안 함" |
| `add("db", { text })` | a direct database change |
| `add("net", { src, method, url, status, ms, sent, res }, t)` | a call a stand-in received; `t` is when it arrived |
| `add(kind, { ..., key })` | the same mark on an event that is not a check |
| `save(dir, { url, note, secrets })` | writes `events.json` and `timeline.json`; `url` is the app's origin, `note` is shown at the top of the page, so name the stand-ins there |

Secrets: password fields are always masked. `mask` is one selector for the other elements that show a secret (default `[data-e2e-mask]`); it hides text, input values and click labels. `show` keeps tokens out of recorded responses. Pass `save` every real secret of the run as `secrets: { name: value }`, session cookie values included; it searches both files and returns the names it found as `leaked`, never the values. `save` also returns the passed count and the failed checks, and makes the process exit 1 on a failure or a leak.

`rec.items` holds what was recorded so far, for example to wait for a log line.

While driving:

- Wait for the condition a step needs (an element, a received request, hydration of the control) with a time limit and a message naming what was awaited. Use a fixed wait only to prove that nothing happens, and state its length in the check.
- Run the browser headless, and pause briefly around each action so a person can follow it.
- On an exception record a failed `check`, and call `save` in `finally`; a run that broke halfway otherwise reads as "all passed".

A failed check is a finding: read the cause, then fix the script if the script was wrong, or report the defect if the feature was. The published run is one uninterrupted run, with its failures left in.

## 4. Check the replay page

Replace `{{TITLE}}` and `{{SEARCH}}` in `replay/index.html` (the same title you gave `createRecorder`, and two to four sentences on what the page is). Then run `node view.mjs <project with playwright>`. It serves `replay/` under a content policy like the artifact's and tries four screen sizes, the key events, every tab, seeking, idle skipping, 4x speed and playing to the end. After PASS, look at the screenshots in `view/`: each `wide-step<n>.png` shows the end of step n, and its screen must match what that step claims. Each `wide-key<n>.png` shows key event n over the screen; read them in order and confirm that they alone tell what was proven, and move the mark if they do not.

## 5. Inspect the record, then publish

Confirm that `save` searched every secret of the run and returned `leaked: []`. Then search `events.json` and `timeline.json` for JWT, key and email patterns with a script that prints only what kind was found and how often; an email typed key by key also matches as its prefixes. Also look through the record and the screen for real people's data. Remove a hit at the recorder and run again, or redact it in the record and mark it as redacted.

Publish exactly five files from `replay/` as a new private artifact with `publish_files`: `index.html`, `events.json`, `timeline.json`, `rrweb-replay.js`, `rrweb-replay.css`. Read the `pages` guide of the `claude-artifacts` tools first. Sharing it further is the user's decision.

## 6. Clean up and report

Stop the processes, drop the databases you noted and delete the build output this run made, and only those. Compare `git status --short` with its state before the run.

Report the link, how many checks passed out of how many, every failure, and what was a stand-in or was not exercised.
