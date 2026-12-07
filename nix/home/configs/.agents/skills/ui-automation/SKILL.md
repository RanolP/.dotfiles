---
name: ui-automation
description: Drive web pages with `ego-browser`, macOS desktop apps with the `cua-driver` MCP, and simulator, device and TV UI with `agent-device`, sending each scenario as ONE call so timing-bound UX survives the agent's own round-trip latency. Covers the one-call form of each tool, where waits and evidence capture belong, how far one call can reach, and the version-matched docs to read first. Use when automating any web page, simulator, physical device, TV or desktop app UI.
---

# UI automation

`ego-browser` drives ego lite, a Chromium browser where each agent works in its own Space on the user's imported logins, without touching the user's tabs or mouse. The `cua-driver` MCP drives macOS app UI in the background through the accessibility tree. `agent-device` drives iOS, Android and TV UI. Each ships guidance matched to the installed version, so read it before the first call of a session rather than guessing:

| Tool | Read first | Then |
|---|---|---|
| `ego-browser` | `ego-browser skill` (ends with `[ego-browser:skill] end of guide`; when that line is missing, save it to `$TMPDIR/ego-browser-skill.md` and read it in parts) | `references/clearing-state.md` before clearing cookies or storage |
| `cua-driver` | the MCP's tool descriptions: `get_window_state`, `run_steps`, `run_script` | act by `element_token`; climb to pixels, the page, or `delivery_mode: "foreground"` only when a response's `escalation` says so |
| `agent-device` | `agent-device help commands` | `help workflow` for the full reference, `help scripting` for batch, `.ad` scripts and replay |

## One scenario, one call

Your own round trip is the slow part of every UI interaction. Each Bash call carries a whole model turn — reasoning, dispatch, reading the result — so two consecutive commands land seconds apart. The CLI itself runs them back-to-back in tens of milliseconds. Measured on 2026-08-21 against one live browser session driven by a CLI, three reads (URL, title, `1+1`) took 168 ms as three separate invocations and 47 ms inside one batched call, and the separate form additionally spent three model turns.

Everything the UI shows only for a moment falls into that gap: a toast that auto-dismisses, a skeleton before its content, a focus ring, an animation mid-flight, a debounced search, a spinner between two screens, a snackbar's undo button. Decide the whole scenario up front, then send it as ONE batch, so the CLI walks it at machine speed and the window is still open when the assertion runs.

### ego-browser

The whole scenario is one JavaScript snippet on stdin, so the click, the wait, the capture and the read share one invocation:

```bash
ego-browser nodejs <<'EOF'
// the ego.* bindings and in-page helpers this snippet may call are listed by `ego-browser skill`
EOF
```

Write the snippet from the `ego-browser skill` output of the installed version; it names the tab, snapshot and Space calls. Throw on the first failed step when later steps depend on it, and collect every result before throwing for a sweep of independent reads.

### cua-driver

`run_steps` sends a list of actions in one MCP call, and `run_script` runs a multi-step script in one call. Start from `get_window_state`, which returns the accessibility tree with each element's `element_token` and a screenshot, then send the rest of the scenario as one `run_steps`.

### agent-device

Steps are `{"command": ..., "input": {...}}`, with every argument inside `input` under the same field names the single command uses:

```bash
agent-device batch --on-error stop --steps '[
  {"command":"press","input":{"target":"id=\"add-to-cart\""}},
  {"command":"wait","input":{"kind":"duration","durationMs":150}},
  {"command":"screenshot","input":{"path":"./cart-toast.png"}},
  {"command":"snapshot","input":{"interactive":true}}
]'
```

`--steps-file <path>` reads the same JSON from a file, which is the readable form once a scenario passes a handful of steps. `--max-steps <n>` caps it and `--out <path>` writes the result. Step positionals and flags still parse but are deprecated, so write new steps as `command` + `input`.

## Put the waits inside the batch

A wait spent between two Bash calls is wasted — the model turn already took longer than the wait. A wait spent inside the batch is the thing that makes the next step land in the right frame.

| Need | `ego-browser` snippet | `agent-device` |
|---|---|---|
| A specific element or text appeared | poll `document.querySelector(<selector>)` until it returns | `wait text <text>` / `wait <selector>` / `wait @ref` |
| A fixed window (animation, debounce) | `await new Promise(r => setTimeout(r, <ms>))` | `wait <ms>`, or `{"kind":"duration","durationMs":<n>}` in a batch step |
| The UI stopped moving | — | `wait stable [quietMs] [timeoutMs]` (defaults 500/10000) |
| This mutation settled | — | `--settle` on the mutating command |

For `agent-device`, prefer `--settle` on the action and continue from its settled diff; reach for `wait stable` after an `open`, a relaunch or a navigation, and for a result that arrives over the network use `wait text "<expected>"` rather than a polling loop.

### A blank or broken screen is a readiness reading first

When a screenshot comes back empty, half-painted or misaligned, the first move is to re-read readiness in the same batch — the cause is a wait condition far more often than the code under test:

| Check | In-page JavaScript | Reads false when |
|---|---|---|
| Fonts settled | `document.fonts.status` → `"loaded"` | Text is unstyled, reflows, or measures wrong |
| Network quiet | `performance.getEntriesByType('resource').filter(r=>!r.responseEnd).length` → `0` | Images and data are still arriving |
| Animations done | `document.getAnimations().length` → `0` | The frame was captured mid-flight |
| Target laid out | `document.querySelector(<selector>).getBoundingClientRect().height > 0` | The element exists but occupies nothing |

`agent-device` reaches the same state through `wait stable` and `--settle`. Any check reading false makes the scenario's wait condition the thing to fix, and the fix is to name that condition — `wait <selector>`, `wait text`, `wait stable` — rather than to lengthen a fixed wait.

## Capture the evidence in the same batch

A transient state is gone by your next turn, so the batch that triggers it also captures it. Put the screenshot, the text read, the bounding-box read and the snapshot comparison in the same call as the action that caused the thing you are proving.

For a window too long or too jittery for one assertion, record it instead and read the artifact afterwards: the `cua-driver` MCP's `start_recording` / `stop_recording`, or `agent-device record start` / `record stop`. Timing you need as numbers rather than frames comes from `performance` entries read in the same `ego-browser` snippet.

### A repro is produced by user actions

A bug counts as reproduced only when real user input -- click, type, key, scroll, drag, navigation through the app's own controls -- brings the symptom on screen. Arrange the preconditions any way the product supports (fixture data, a QA account made through the product's QA MCP, a feature flag, a mocked response), then let the input do the rest. Reads such as `eval`, `get`, `snapshot` and the accessibility tree confirm what the screen shows; a symptom written into place by `eval`, a storage write or a DOM edit proves only that the write works, so it is no repro, and a fix built on it has nothing to verify against.

Static end-state verification is the one case that needs a single capture: when the thing you are proving is the settled screen — its layout, content and styling — take one screenshot plus one DOM and computed-style dump after the scenario finishes, instead of photographing every step on the way there. A state that persists is still there at the end, so the per-step shots add cost and no coverage. A state that expires is not, which is why everything transient stays captured in the batch that caused it.

## Inspect the settled screen by defect class

Read the end-state dump against these five classes and emit the query result for each one, in this order. A class earns the word "none" only after its query came back empty:

| Class | Query on the settled DOM |
|---|---|
| Occlusion | Bounding boxes of the target and its neighbors intersect, with `z-index` putting the wrong one on top |
| Overlap or overflow | `scrollWidth > clientWidth` (or `scrollHeight > clientHeight`), and sibling boxes intersecting |
| Missing image | `img.naturalWidth === 0` |
| Empty value leaking | Visible text matching `null`, `undefined`, `NaN`, `{}`, or an empty template slot |
| Blurred or broken raster | `img.naturalWidth` under half the element's rendered width |

One `eval` returning an object keyed by class collects all five in a single round trip, which is what keeps this a fixed cost per screen.

## How far one batch reaches

A batch reaches exactly as far as the scenario you can decide without looking. The moment a target comes out of a snapshot you have not read yet, the batch ends there:

1. Batch up to the decision point, ending with the `snapshot -i` (or `find`, or `get`) whose output you need.
2. Read it, pick the ref or selector.
3. Batch the whole rest of the scenario from there.

Two or three batches for a long journey is the shape to aim for. A stable, known path needs no split at all: `agent-device` refs stay valid until the app state changes, and a known label or id survives a mutation, so a scenario written against ids and labels batches end to end.

A batch is for the journey you are walking now. For one you will run again, record it to a file and replay that file -- the `record-replay` skill carries the arm-and-publish shape, the secret-safe `--record-as` fill, the saved `ego-browser` snippet, and the divergence-resume loop.

## Environment traps that read as product bugs

Each of these produced a wrong verdict once. Check the matching one before reporting a defect.

- **The instance is not the one you meant.** Before the first action, confirm the target by a stable marker -- the URL host, the bundle or package id, a build or environment label on screen -- since a production tab, a second simulator or a look-alike window answers the same commands. Window order and title alone identify nothing; put the marker in every screenshot you report, so the capture itself shows which build it came from.
- **The browser is not the one you named.** `ego-browser` drives ego lite, a Chromium build, so a Safari or Chrome verdict needs that browser itself. Read `navigator.userAgent` before any browser-specific verdict (`Version/<n> Safari/605.x` is Safari). Desktop Safari is driven through `safaridriver --port <port>` or by the user; DRM playback is judged only in a real Chrome launched as below.
- **The display is asleep.** Measured with Chrome and unverified for ego lite: a sleeping display makes Chrome stop producing frames, so a screenshot, a batched step list and any `requestAnimationFrame` wait hang while navigation and a plain JS evaluation still answer, and a key press on a `hidden` tab never reaches the page while typing into a field still fills it. Check `system_profiler SPDisplaysDataType | grep Asleep` and `document.visibilityState`, wake it with `caffeinate -u -t 2`, and keep it awake through a long capture with `caffeinate -d -t <seconds>`.
- **`agent-browser` headless Chrome never paints.** On this Mac (Chrome for Testing 148, 2026-11-07) `requestAnimationFrame` stalls unless Chrome runs with `--headless=new --disable-gpu-vsync --disable-frame-rate-limit`, so the app never mounts and screenshots time out; even with the flags one capture can pass 60 s. Probe with `agent-browser --session <s> eval 'new Promise(r=>{let d=false;requestAnimationFrame(()=>{d=true;r("raf ok")});setTimeout(()=>{if(!d)r("raf STUCK")},2000)})'`.
- **A Next.js dev server opened from a LAN host never hydrates.** `next dev` blocks `/_next/webpack-hmr` for any origin other than localhost, so a page opened as `https://<lan-host>:<port>` renders server HTML with no React attached. Add the host to `allowedDevOrigins` in `next.config.js` and restart before reviewing on a LAN device.
- **The screenshot you read is scaled.** The Read tool shows a large screenshot downscaled, so a coordinate read off the displayed image must be multiplied by original width / displayed width before a tap (a 1080-wide Android capture displays at 923, factor 1.17). Read the original capture rather than a pre-shrunk copy, whose factor differs, and take the scale as the first hypothesis when a tap lands on nothing. Prefer a role, label or id over any coordinate, and read a coordinate only off a screenshot taken after the last action, since the one before it shows a layout that may have moved.
- **`DEVICE_IN_USE` with no session.** When `agent-device open` reports the device in use but `agent-device session list` is empty everywhere and `~/.agent-device/device-claims/` holds no entry for it, a long-lived daemon is holding a stale claim in memory: `kill` the `pid` in `~/.agent-device/daemon.json`, and the next command starts a fresh daemon.
- **iOS runner signing and its env.** With no Apple ID account in Xcode, the default runner bundle ID fails with "No Accounts / No profiles"; start the daemon with `AGENT_DEVICE_IOS_TEAM_ID`, `AGENT_DEVICE_IOS_RUNNER_APP_BUNDLE_ID` and `AGENT_DEVICE_IOS_RUNNER_TEST_BUNDLE_ID` set to your team's prefix and leave `AGENT_DEVICE_IOS_PROVISIONING_PROFILE` unset, since it fights automatic signing. These are read only at daemon start, so kill the daemon first.
- **`record start` stuck after a runner restart.** It keeps failing with "not reached a confirmed terminal state" until `~/.agent-device/sessions/<session>/screen-recording.resource.json` is moved aside. A `press` during recording can restart the runner, so check this first when a recording fails.

## The user's screen is theirs

- Launch automated surfaces behind the user's windows: web in an `ego-browser` Space; apps through `cua-driver` background delivery, foreground only for the one action that needs it; real Chrome only for DRM, with the flags below.
- Raise a window once, at the step that needs it, and keep activate calls out of loops, timers and retries. A page that must stay in front gets the flags, or stop and ask.
- Copy this section into every runtime-check worker's brief. Stop every loop and process you started before reporting, naming any that must keep running.

## Designing the UI you check (the (UI) rule)

Let the UI explain itself: pick the layout the data's real shape and volume call for, give each element one label, and when you reach for copy to explain layout or usage, fix the hierarchy or affordance instead. Keep field labels, units, empty-state guidance and accessible names.

## Keep an automated Chrome behind the user's windows

- **Launch it in the background.** When a check needs a real Chrome (DRM), start it with `open -gna "Google Chrome" --args --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling ...`, so it neither takes the foreground nor stalls while hidden.
- **A throttled page is a launch-flag problem.** Treat a throttled or `document.hidden` page as missing flags: relaunch with them, then drive the window's own active tab with `Page.navigate`. A tab opened by `Target.createTarget {background: true}` or `/json/new` is inactive and reads `hidden` whatever the flags.
- **Raise once, never in a loop.** `Page.bringToFront`, `Target.activateTarget`, `/json/activate`, `osascript ... activate` and `open` without `-g` each take the user's input away; call one at the single step that needs it, and keep all of them out of every loop, timer, watcher and retry.

## A browser the user logs into, and a desktop app from a worker

- **Keep the user's login.** ego lite imports the user's Chrome data at onboarding, and each agent's Space runs on that profile, so a logged-in site needs no login step. Read `references/clearing-state.md` from `ego-browser skill` before clearing cookies or storage, since the profile is the user's.
- **Drive a running app through `cua-driver`.** Read `get_window_state`, act by `element_token` in the background, and climb to pixels, the page, or `delivery_mode: "foreground"` only when a response's `escalation` names that rung; `bring_to_front` takes the user's focus, so call it at most once, at the step that needs it.
- **Leave a desktop GUI app's launch to the user.** `gui-launch-guard.py` denies the launch and hands it back as a `! <command>` line; for a reported crash, read the `parentProc` field of `~/Library/Logs/DiagnosticReports/<App>-*.ips` first.

## Ordering facts

`agent-device` runs stateful commands (`open`, `press`, `fill`, `type`, `scroll`, `back`, `alert`, `replay`, `batch`, `close`) serially within one session, so a batch is already the serialized form. Concurrency belongs to read-only commands, or to separate sessions and devices — an `ego-browser` task Space and `agent-device --session <name>` isolate them.

Read a verdict from the structured output, not the message text: `agent-device --json` puts the wait verdict in `error.details.reason` (`wait_target_absent`, `wait_capture_stalled`, `wait_deadline_exceeded`, `wait_stable_timeout`), and `agent-device --level digest` shrinks a response you only need the outcome of.
