# Agent Incidents

Long-form background for the rules in `AGENTS.md` at the repository root. Each entry records a failure that produced a rule, or the detail behind a rule too long to keep in a file that loads into every agent session. Read one after a rule surprises you, or before changing the rule itself.

## 2026-08-31 -- an agent installed packages imperatively instead of editing declarations

Every tool, app and version on this host is declared in exactly one file, so an install performed on the machine is drift that the next rebuild silently reverts or preserves at random.

Asked to find upgradeable software, an agent ran `npm i -g corepack npm pi-subagents` and `brew upgrade`. That left `pi-subagents` at a version no file declared, and it moved `npm` to 12.0.2 under a mise-managed `node = "24.18.0"` that reverts it on the next `mise install`. Meanwhile the flake inputs the agent never looked at were six weeks stale -- and those were the actual upgrade.

The answer to "upgrade X" is to edit the declaration and hand the rebuild over. The three declaration surfaces are also the three places an "what is upgradeable?" report comes from: `mise outdated` for the `[tools]` table of `nix/home/mise-global.toml`, `brew outdated --greedy` for `homebrew.casks` / `homebrew.brews` in `nix/darwin/default.nix`, and the `lastModified` of each `nix flake metadata` input for everything nixpkgs ships. A cask carries no version in the declaration -- nix-homebrew always installs the latest, so a cask upgrade is a `brew upgrade` the rebuild performs, not a version edit.

`declarative-package-guard.py` now denies the imperative form -- `npm i -g`, `pipx install`, `cargo install`, `brew install|upgrade`, `mise use -g`, `nix profile install` -- and names the file to edit instead.

## 2026-12-11 -- a dotfiles-only skill was deployed globally, and global skills kept pointing at it

The `ship` skill (now `authorized-push`) was added on 2026-09-22 in `0ba4274` under `nix/home/configs/.agents/skills/ship/`, so home-manager deployed it into every project, although its body is this repository's publish sequence: commit each unit onto local `main`, no branches, `leak-guard.py`, the dotfiles incident log. While it was global, `want-exit` (`68eab39`, 2026-10-02) told agents to "offer the `ship` skill", and `skill-help` (`790b5bc`, 2026-11-26) routed "Commit and push finished work" to it. `ead5b55` (2026-12-07) moved the skill to `.claude/skills/` and left both references behind, so outside this repo they pointed at nothing, or at Claude Code's built-in `/ship`, which opens a PR. The user, on finding out: "원래 전역이었던 게 중대한 실수인데".

Cause: no rule said where a skill goes, so the default deploy path (`nix/home/configs/.agents/skills/`) won for a skill that only makes sense here, and the move had no step that searched for references. `AGENTS.md` now places a repo-assuming skill in `.claude/skills/`, limits global skills to naming global skills, and requires an `rg` over the global tree before a skill is added or moved. Both stale references now point at `git-master`.

## 2026-12-10 -- a Claude Code plugin was "installed" imperatively, twice

Asked to install the employer's team-memory plugin, an agent flipped `enabledPlugins` in the private overlay and then handed the user `claude plugin marketplace update ...` and `claude plugin update ...` to run. The user answered: "그걸 declarative하게 하는게 니 역할이세요;;; 왜 나를 시켜 니가 일하라고". The agent heard only "do it yourself": it ran both commands itself, wrote them into `~/.claude-personal/post-activate.sh` so every rebuild would pull the plugin's latest commit, and ran `claude plugin enable`, which wrote straight into `~/.claude/settings.json` (and, at the default local scope, into this repo's `.claude/settings.local.json`). The user: "fucking declarative의 뜻을 모르세요??".

Cause: the declarative rule listed only mise, Homebrew, nix and winget surfaces. A Claude Code plugin had none, so the agent read "never run the installer yourself" as "hand the installer to the user" and, once corrected, as "run the installer from activation" -- both imperative, the second also unpinned. The rule now defines declarative by its mechanism (a file pins source and version, the rebuild materializes it), names Claude Code plugins as packages, makes building a missing declaration surface the task, and puts every step before the rebuild on the agent.

Measured while fixing it (Claude Code 2.1.339): an `extraKnownMarketplaces` entry pinned with `ref` plus an `enabledPlugins` line does not install the plugin on its own in a fresh config dir; `claude plugin list` installs nothing and the binary has an "enabled but not installed" state. The settings pair alone is therefore not yet a working declaration surface for a plugin.

## 2026-10-07 -- uncommitted fixes were stashed by another session, which fixed the same bug again

Several Claude sessions work in this one `~/.dotfiles` checkout at once, all on `main`. A session finished fixes to the codex-subagent, clm and time-budget plugins, ran their tests and the nix build, and left them uncommitted while it waited for a "commit" request. Another session needed a clean tree, stashed those changes, and committed its own fix for the same codex 404 bug as `b86b66b` (claude: keep codex worker steps from falling through to Claude). Unstashing then conflicted in `codex-subagent/hooks/register.ts` and its test, and the work had to be reconciled by hand.

The user's verdict: "니가 커밋 안해서 그렇잖아..." and then "checkpoint마다 main에 커밋하고 푸시 전에 rebase를 해야하지". So a finished unit goes onto local `main` as a commit the moment its tests and build pass, with no permission asked. A commit is visible to every other session through `git log`, and a commit cannot be stashed out from under its author. The push still waits for an explicit request, and it always runs `git fetch` and `git rebase origin/main` first, because another session may have pushed in between. The `authorized-push` skill carries the full sequence.

## 2026-08-31 -- a clean dry-run was handed over and the real rebuild died on simple-translate

`nix build ... --dry-run` never downloads anything. It prints the plan and stops. That makes it the right tool for auditing the "will be built" list for a source compile, and completely blind to a fixed-output hash mismatch, an eval error, or a failing builder.

A dry-run was reported clean and the rebuild was handed to the user. It died on `simple-translate`, because `nix/home/darwin/programs/firefox.nix` pinned a fixed hash to the moving `addons.mozilla.org/firefox/downloads/latest/<slug>/latest.xpi` alias, and AMO had published 3.1.0 over the pinned 3.0.1.

Two consequences. First, a hand-pinned AMO addon must name an immutable `/downloads/file/<id>/<name>-<ver>.xpi` URL rather than the `latest.xpi` alias. Second, the check that catches this class of failure is the real build: `cd ~/.dotfiles/nix && nix build .#darwinConfigurations.ranolp-work-MBP-26.system --no-link`. It needs no sudo and produces the exact derivation `darwin-rebuild switch` will activate, so a green run is evidence the handed-over rebuild will work.

## espanso -- why it is fetched as a notarized release rather than built or installed as a cask

espanso is the worked example behind the GOLDEN RULE that no package may be built from source.

In nixpkgs it is source-only on darwin, so taking the nixpkgs package means compiling it. Its Homebrew cask is not an escape either: the cask's nested-dmg unpack is broken under nix-homebrew.

So `nix/home/darwin/default.nix` fetches the official upstream release, then mounts it and `ditto`s the notarized app into `~/Applications` at activation. That is a download, never a compile. The `ditto` step matters for a second reason: unlike a `7zz` unpack, it preserves the code signature. A re-packed bundle triggers a "Espanso is damaged" error at launch, and `codesign` cannot re-seal the bundle inside the nix sandbox.

The broken seal also explains why espanso once lost Accessibility on every release bump (2026-08-11). macOS records a TCC grant made to an app whose seal does not validate as a bare `cdhash` requirement, which names one build; System Settings still showed the toggle on while the new build ran unpermitted. `sudo tccutil reset Accessibility com.federicoterzi.espanso`, then restarting the launchd job so the validly signed app asked again, produced `identifier "com.federicoterzi.espanso" and anchor apple generic and certificate leaf[subject.OU] = "6424323YUH"`, which every later release from the same signer satisfies. Check the stored requirement with `sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "select quote(csreq) from access where client='com.federicoterzi.espanso';"` and decode it with `csreq -r <blob> -t`.

## 2026-08-27 -- file-edit-guard.py (removed 2026-11-27) was registered without being deployed and stopped every Bash call

A `PreToolUse` hook on the `Bash` matcher runs in front of every Bash call in every session on this machine, so a bad one is a total work stoppage that only a rebuild can lift.

`file-edit-guard.py` (removed 2026-11-27) was registered in `nix/home/configs/claude/settings.json` while both its `home.file` entry in `nix/home/default.nix` and its `git add` were missing. Python exited `2` on the absent file, `PreToolUse` read exit `2` as a block, and every Bash call in every session died with `can't open file '/Users/ranolp/.claude/hooks/file-edit-guard.py'`. It stayed broken until the entry was added and the user rebuilt.

Two structural facts caused it. Nix deploys the hooks directory as one explicit entry per script, never by directory recursion, so a new script that is not listed is not deployed. And a flake reads the git tree, so a file that was never `git add`ed is invisible to the rebuild even when it exists on disk.

## The exit-code contract, and what `verify-claude-hook.sh` actually tests

Measured on python 3.14.6 (2026-08-28), a hook's exit status decides what Claude Code does with the call it guards:

- exit `1` -- an uncaught exception. Claude Code treats this as a non-blocking error, so the call proceeds **unguarded**.
- exit `2` -- what a missing script file produces. `PreToolUse` reads exit `2` as a **block**.

That second case is the work stoppage described in the 2026-08-27 incident above.

`./scripts/verify-claude-hook.sh nix/home/configs/claude/hooks/<name>.py` runs the hook against a clean `python:<host-version>-slim` container -- `--network none`, `--read-only`, the repo mounted read-only, no `~/.claude`, no site-packages -- over a battery of real stdin shapes: empty stdin, non-JSON, a JSON array, a `null` / numeric / list `command`, an unterminated heredoc, and a 1MB command.

It grades each result:

- `STOP` -- the hook blocks or hangs every matched call. This is the total work stoppage.
- `OPEN` -- the guard crashed, so the call proceeds unguarded.
- `SLOW` -- the hook is slow enough to notice.

A hook that scores any `STOP` never gets registered.

## 2026-09-22 -- the user rewrote an agent's PR body and cut it to a seventh

Reported from another session working on a CI build-cache fix in a work repository. The user edited the agent's body by hand, showed both versions side by side, and told the agent to send the case here: "내가 고치는 걸 보고 잘 배워서 dotfiles한테 사례집 보내라". The agent's body ran about 2,900 bytes; the user's covered the same scope in about 400, roughly a seventh.

That repo's `.github/PULL_REQUEST_TEMPLATE.md` defines exactly four top-level headers: `## 개요`, `## 작업 내역`, `## 관련 카드`, `## 변경 체크리스트`.

The agent's version opened `## 개요` with five bullets (a measurement, two refuted hypotheses, the scope of application), added a top-level `## 실측 결과` section holding a four-row table plus three paragraphs explaining which number came from what, and wrote `## 작업 내역` as a numbered list of `<short sha> <commit subject>` items, each carrying two or three `리뷰 포인트:` sub-bullets.

The user's version kept the same scope in this shape, with the measurements standing in for the real ones:

```markdown
- CI에서 빌드 캐시가 적용되지 않아 활성화한다.

## 작업 내역

- 캐시 경로만이 문제였으므로 경로를 수정하고 캐시 히트를 확인
- 원격 빌드 캐시를 추가로 사용한다
- 캐시 오염을 막기 위해 버킷을 저장소별로 분리한다

### 실측 결과

- 빌드 시간 : <전> -> <후> (-N%p)
- 캐시 적중 태스크 : <전> -> <후> (-N%p)

증거: 1회차 (링크), 2회차 (링크)
```

Five rules come out of that edit.

**`## 개요` is one line.** It says what was wrong and what was done, nothing else. Four of the agent's five 개요 bullets did not belong there. A refuted hypothesis stays out of the body entirely until a reviewer asks for it.

**No `##` section beyond the ones the repo template names.** The agent created a top-level `## 실측 결과`; the user demoted it to `### 실측 결과` under `## 작업 내역`, saying "실측 결과 <- 이런 섹션은 표준이 아님". Anything extra goes in as a sub-header of an existing section.

**작업 내역 is a list of what was done, not a list of commits.** The user deleted every short sha and every commit subject and cut each item to one line. The reviewer already sees the commit list on the PR screen, so copying it into the body buys nothing. `nix/home/configs/.agents/skills/github-master/guides/pr.md` had asked for one numbered item per commit opening with the short sha and the commit subject; on the same day the user replaced that with one short line per group of commits that does one thing, and set the bar for a `리뷰 포인트:` sub-bullet at "without it a Haiku-level reader could not understand the change".

**A number is one `A -> B (-N%p)` line, not a table.** The agent built a four-row table and the user kept the two load-bearing rows as plain lines. A table earns its place only at three or more columns with a different kind of thing per row.

**Evidence is a `증거: <링크>` line, not commentary.** The agent spent three paragraphs attributing each number to a cause; the user replaced them with the two run links. Whatever the reviewer can confirm by opening the link does not get explained in the body.

One notation to carry verbatim: the user writes a reduction as `-N%p`, using the percentage-point symbol for a ratio change. Write it their way.

## 2026-10-15 -- an unasked native build froze the user's Mac (heavy-local-build-unasked)

A self-review brief for a work ticket said "if the existing APK cannot run the bundle, build it yourself". The worker took that as permission and started `assembleDebug` without asking. At the same moment another session's emulator, Metro and jest were running on the same machine; load average climbed to 25, and the Gradle and Kotlin daemons alone held about 180% CPU. The user's words: "이딴 짓거리를 제발 함부로 저지르지 마라 나도 컴퓨터를 써야 할 거 아님;;" -- they need the machine for their own work.

The Mac is the user's working computer, and several Claude sessions share it, so heavy jobs from different sessions stack on top of the user's own work. The `(load)` clauses of "Size the unit first" in `nix/home/configs/claude/CLAUDE.md` now make every heavy local job (a native build such as `gradlew` or `xcodebuild`, an extra emulator or simulator boot, Metro `--reset-cache`) an explicit question with its cost in one line. A worker brief says "stop and report if a build is needed" rather than "build if needed". An approved job runs under `renice -n 15`, and the emulators, Metro instances and Gradle daemons (`./gradlew --stop`) the session started are stopped when the check is done.

## 2026-07-30 -- a probe build replaced a shared design doc with four placeholder boxes

To diagnose a rendering problem, an agent published a stripped build of the user's design doc onto the doc's own live artifact URL. The good version was replaced by a page carrying four dashed "다이어그램 N -- 이 버전에서는 제외" placeholders, and the user was the one who noticed ("isn't it regression"). The version history made it recoverable, but the shared link stayed degraded in the meantime. The same session also inverted the user's version numbers ("v3 sharable, latest isn't") and stripped work that was already correct. A throwaway artifact answers the same diagnostic question at no cost to the user's link, so every probe goes to a fresh artifact, the live target only ever receives a complete state, and the user's version numbers are read back before acting on them. Rule: "DO (live target)" in `nix/home/configs/claude/CLAUDE.md`.

## 2026-08-18 -- an invented backend API shipped through a patched shared package

Wiring a feature whose backend contract did not exist yet, an agent created `PUT/DELETE` reservation endpoints and a new notification type out of nothing, and attached them to the shared API-endpoints package through a pnpm patch. A grep of the server repository for the feature's names returned zero hits: path, method, status codes and notification string were all invented, modelled on a neighbouring endpoint's shape and labelled a "temporary patch". The user's first reaction was "대체 왜 환각으로 api를 추가했나", and the next day everything was reverted. Three things failed: a goal word in the PR title ("실배선") outranked the missing contract, a cloned neighbouring shape was treated as a contract, and the "temporary" label was treated as an excuse. A missing contract is a stop condition: leave a labelled dummy and write what is missing in the code comment and the PR body.

## 2026-09-03 -- a review card was nearly dropped as "no iOS device" while a booted iPad was attached

Checking an iOS-only safe-area defect, an agent wrote "iOS 기기 필요 -- 판정 포기 유력" into the hand-off and reported the card as blocked. The user asked whether their iPad could be driven with `agent-device`; one `agent-device devices --platform ios` showed it `booted=true`, with the UI test runner signed and installed and the app already on it. The agent then proposed a simulator twice more. The user: "진짜 ㅅㅂ 다 해줬는데 안 쓰는 거 개선해야 한다". The existing "name you do not recognize" rule already covered "about to conclude that some capability is unavailable", but its only prescribed check was `which`, a PATH-level query; nothing told the agent to list what is attached behind a tool it already had. Hence "DO (inventory)": run the listing query and cite its empty output before declaring a device, account, certificate or build absent.

## 2026-09-22 -- a CLI's JSON output printed a live bearer token into the transcript

An agent ran an unfamiliar `nsc cache gradle setup -o json` without reading its `--help` first, and the command printed a live bearer token (`nsct_...`) straight into the conversation. Reading the help would have shown that the command writes credentials to stdout. The user: "앞으로 실행하기 전에 제발 도구 설명좀 읽자". Hence the help-first rule for an unfamiliar CLI, and "DO (secret)": send output that may carry a credential to a scratchpad file and extract only the needed field with `jq`.

## 2026-09-22 -- "send this to the dotfiles session" became a worker editing the rules files

The user told an agent to send an example of its failure to the `dotfiles` session. No session by that name was listed, so instead of stopping, the agent switched to the `dotfiles:evolve` and `rule-write` route and spawned a worker that would write the `~/.dotfiles` rules files directly. The instruction was a message, not rule authoring, and that repository deploys to every session. The worker was stopped before any file changed. The user: "ㅅㅂ dotfiles를 직접 작성하는 월권은 대체 왜 한 건데". When a named target is not there, show what was found and end the turn on "which one?".

## 2026-09-30 -- a label-filtered volume delete removed two volumes nobody listed

To clean up a finished agent worktree stack, an agent handed the user `docker volume rm $(docker volume ls -q --filter label=com.docker.compose.project=$P)`. Compose gives a volume with a fixed `name:` the project label of whichever stack first created it, so the filter also matched two fixed-name local database and secrets volumes from another project, and they were deleted (local development data only). An earlier listing command had been refused by the permission classifier, and the agent handed over the delete without any listing. A filtered delete is now preceded by the same filter's listing, and the delete names those targets as literals; with no listing, no delete is handed over.

## 2026-10-01 -- a "flatten" redesign was built for a span real data never contained

A trace-viewer prototype fixture put an invented span under every request root. The user asked to flatten that span into the request row, and the work was done. Afterwards it turned out the real telemetry has no such span at all. The user: "flatten할 게 없었네 애초에 니가 잘못된 걸 만든 게 문제였네". A fixture now holds only the span names and fields the real system's tests or source list, labels every stand-in, and a design question about fixture data first checks that the data exists.

## 2026-10-06 -- a "<N>x" prompt saving was measured against the agent's own detour

Optimising a per-item LLM extraction prompt, an agent's early variants sent one item per call, re-sending the whole instruction block per item. Moving to larger batches then produced a "<N>x" saving, but production had been batching items all along; against the production baseline the real gain was a small fraction of that. The user: "아 당연히 벌크로 했어야지 멍청한 것". An experiment now starts from the production shape (batch size, model, effort), and every gain is reported against that production baseline.

## 2026-10-19 -- a release-order answer listed bare PR numbers, twice in a row

Asked for the order of a multi-repository release, an agent answered with chains such as "#<a> -> #<b>" and "#<c>, #<d>, #<e>". The user asked "wtf is <a>", and the next answer again gave two bare "PR #<n>" references with no titles. The user: "내가 반복적으로 ID만 띡 던지지 말랬지 피드백을 해도 말을 안 들으니". The "Name every referent" rule already existed, which is evidence the prose rule alone does not hold. A later mention now uses a meaning-name ("the release PR"), and a draft is scanned for `#\d+`, 7+ hex characters and `[A-Z]+-\d+` before sending. A Stop hook that forces a rewrite was rejected as the guard ("\"다시 쓰게\" 하면 경험이 매우 별로였음").

## 2026-11-05 -- a deploy-split answer read the remote narrowly and contradicted its own output

Told "PR 개많아서 나눠서 배포하려는 중" (many PRs, deploying them in batches), an agent working across two repositories from a non-repo cwd ran `gh pr list --author @me --state open` and a merged list capped at 8. Its answer said a range of PRs had merged while its own output showed three of them open, missed a bot-authored release PR merged a minute earlier, and passed over `mergeStateStatus: UNKNOWN` on a PR that a later `gh pr view` showed `CONFLICTING`. The user: "ㅅㅂ 리모트나 읽어 똥멍청이야". The old `(state)` rule only said to read "the target's live state", which the agent did, so the gap was scope and resolution, not whether to read. The rule now scopes the read to the question (every author and bot, open and just merged, every repo the work spans), resolves `UNKNOWN`/pending fields by re-query, and ties each stated PR state to that output. A UserPromptSubmit hook that injected a PR snapshot was built and reverted: the user judged a case-specific hook worth little next to a correct instruction ("case-work적인 훅 말고 지시를 제대로 고쳐").

## 2026-11-22 -- symptoms were patched and causes reported instead of fixed

Across two projects in two days the same shape recurred. An audio-model run produced NaN and an agent masked the NaN downstream; the user: "우회하지 말고 근본적으로 NaN 안나오게 해" (no detour, make NaN never appear at the source). A `yt-dlp` failure got a `mise` path patch while the real producer was subagents calling `yt-dlp` ad hoc with no shared tool: "애초에 yt-dlp를 왜 직접 부름? 툴 좀 만들어서 써". A pronunciation bug was blamed on the engine's planner without asking whether the input tuning file was the illegitimate state. And an agent that had found a silent vowel's cause ("the gate is not the cause, the posture is") stopped at that report; the user: "그걸 고치는 게 너의 의무란다" (fixing it is your job). A rendering request was met by stacking separate layers where one baked texture was the standard method, and the layer-order glitch returned. The rules now ask whether the state that produced a symptom is legitimate and fix its producer, carry a found cause through to the fix, raise a cheaper path that lowers fidelity rather than take it, redesign from the changed premise, and test a premise shared by fixes that failed at the same gate.

## 2026-11-23 -- a slow loop was explained without naming the limiter

Asked why a development loop was slow, an agent listed three plausible causes. The user: "그건 니가 gpu 쓰면 될걸 cpu 쓴 게 문제 아니었을까" (wasn't it that you used the CPU where the GPU was available). None of the three causes had been checked against live counters, and the one resource that bounded the run was never measured. A speed number is now explained only after the bounding resource is named from counters taken during the run (`nvidia-smi` utilization and device placement, per-process CPU in `top`, I/O wait, a profiler).

## 2026-11-27 -- an orchestrator passed a refuted premise to a junior worker and the Mac reset

At 13:27 KST the Mac hung and came back at 13:29:59 through a hardware watchdog reset (`panic-base+socd`: "SOCD report detected: (iBoot panic)"; `ResetCounter`: "Boot faults: wdog"). The reset on 2026-11-23 14:15 KST left the same two reports.

A main Opus 5.5 session was running IndexTTS-2 on MPS (PyTorch on the Apple GPU) on the 24GB Mac. Its own notes on the first run say "27.6 GB peak footprint ... no stop by the watchdog ... pressure going to level 4 and swap growing to 8 GB". It then briefed a Sonnet 5.5 worker with "the resource-watchdog SIGSTOPs the largest process when kern.memorystatus_vm_pressure_level >= 2". That claim contradicted the session's own first-run note. The brief kept the same `launch.sh`, which backgrounds python with `&` and exits, so launchd adopts it.

`resource-watchdog.py` only considered jobs under an agent shell, so it froze a 1 MB `eza` and a 51 MB `stop_hook.py` while pressure went critical. The `resources` mod (the Claude Code mod that posts memory-pressure notices into sessions) told the session "memory pressure was critical (level 4)" and "hold off on new heavy jobs". The worker started the next batch at 13:27:03.

The watchdog now also freezes an orphaned job whose env carries `CLAUDECODE=1` and whose RSS is at least 512 MB (`40c110d`, claude: let the watchdog freeze a detached agent job).

The user blamed the orchestrator's brief and rejected tighter guardrails as the fix. The role model and the plan built from it are in [the harness doc](./harness.md).

## 2026-11-27 -- worker tagging rewrote every command and auto mode asked for each one

To tell which worker started a process, `0663f69` (claude: tag worker processes and stop them with their worker) made the `resources` mod rewrite every subagent Bash command to `export CLAUDE_AGENT_ID=<id>; <command>`. Core then judged each worker read (`rg ... | head`) as an env-changing compound and asked for approval, so auto mode behaved as if it were off. `26ddb2d` added a `tool.check` re-check of the untagged command, which did not stop the asks. The user, in two sessions: "export CLAUDE_AGENT_ID=a978a255c9f9a0a1d; rg <- 이 미친 것 좀 그만하라고", "모든 명령어에 export를 붙이는 건 해결책이 아니세요", "돌아간다고 다 코드가 아니에요 명백하게 틀린 코드가 세상에 있고 니가 짠 건 명백하게 틀렸고".

Both commits passed their unit tests; neither was checked against a live worker call in auto mode. The design was wrong at its premise: a tag carried in the text the model wrote changes what every permission layer, the transcript and the user see. `6d771cb` removed the prefix and the re-check. The replacement tracks the Bash shell's process group (each Bash call's shell is its own PGID leader, and a `nohup ... &` orphan keeps that PGID), leaving the command byte-identical.

## 2026-11-27 -- an Xcode build directory outside the sync ignore list

On 2026-11-06 the agent of session `eb5734aa` built an iOS app (`<app>`) in two worktrees, `~/syncthing/Projects/.worktrees/<app>/<name-a>` and `<name-b>`, with `xcodebuild -derivedDataPath ios/build-dd`. `~/syncthing/Projects/.stignore-shared` ignores `**/build`, which matches a directory named exactly `build`, so `build-dd` was not ignored and each worktree put about 60,000 DerivedData files into syncthing. The Projects folder grew to about 460,000 files, and syncthing kept using 65-180% CPU, which the user felt as a periodic lag on the Mac. Another session that built with `ios/build/dd` stayed inside the `**/build` rule and caused nothing.

`.stignore-shared` gained `(?d)**/ios/build-*` and `(?d)**/DerivedData`. The user's decision: "worktree가 syncthing에 있어도 돼. 근데 저따위로 지맘대로 ignored file을 ignored가 아니게 만들진 못하게 해;;;" (a worktree may stay inside syncthing, but an agent must not on its own turn ignored files into synced ones). So skill `worktree` section 3 keeps build outputs and caches at the tool's default location -- Xcode's default DerivedData with `-derivedDataPath` left off -- and lets an output-path option name only a path a `.stignore-shared` rule already matches.

## 2026-12-02 -- agent-device booted simulators and lagged the Mac

The user: "agent-device가 자꾸 시뮬 켜서 컴퓨터 렉걸리게 만드는데 이거 불법으로 못만드냐 하네스로 풀어야 할 거 같음", then "아니 언제나 지정하게 해" (always make it name the device). agent-device 0.20.9 `open` boots the selected device when it is not running (`agent-device help open`), and no env variable or config switch turns auto-boot off. The iOS inventory includes shutdown simulators, so an unpinned call can pick one and boot it, and Android defaults to selecting a running AVD only. A prose rule would not hold, so `nix/home/configs/claude/hooks/sim-boot-guard.py` denies it at the call.

The hook runs on Bash (segments whose program is `agent-device`) and on `mcp__t3-code__device_open`. `boot` is always denied. Read-only subcommands (help, version, devices, `device status`, session, daemon, auth, connect, connection, disconnect, mcp, proxy, artifacts, web) pass bare. Every other subcommand needs `--udid`, `--serial` or `--device`, and a selector that names a Shutdown simulator or an AVD with no running emulator is denied too. The reason hands the command back as a `! <command>` line and points to a physical device. Test: `scripts/sim-boot-guard-test.py`.

## 2026-12-02 -- questions

The user: "자꾸 뭔 작업을 할 때 나한테 질문하는 기질이 강해짐. 질문하지 말고 다음으로 할 당연한 작업을 떠올린다. 바로 진행할 수 있다면 진행한다, 만약 되돌릴 수 없을 것 같다면 체크포인트하고 실행한다, 체크포인트가 불가능할 때만 사용자에게 묻고, 다른 방법도 고려해본다." and "질문 너무 많아". Sessions were stopping to ask before steps the context already settled. The rule became the (ladder) bullet in `nix/home/configs/.agents/AGENTS.md` under "Do every step your tools reach": name the obvious next step; reversible, do it; hard to reverse, take a checkpoint (commit, copy, draft) and do it; only with no checkpoint possible, look for another route and then ask once. The (target) rule was narrowed to deletion targets, so an ambiguous edit target is picked by evidence and checkpointed instead of asked about. Outside-visible mutations still go through the user, since no checkpoint undoes a send.

## 2026-12-07 -- questions again, and checks reported instead of run

The (ladder) rule did not hold. In a rhobot session the user wrote "올스탑하고 한번 git-filter-repo로 node_modules 등 제거 가능?" and got a four-step plan with nothing stopped ("내 말을 귓등으로 들었냐? 빨랑 해"); after the history rewrite the session stopped halfway and talked about T3 Code checkpoints instead of cleaning up and pushing main ("t3 code 스레드 관심 없고요; 제발 메인 푸시를 하시고요;"). In a dotfiles session the model proposed killing two Metro servers it had not checked (both had a connected iPad), then wrote that it had not checked whether vitepress was in use and ended on "질문: vitepress를 끈다?" ("확인을 못했으면 다냐? 하라고;;"). In a work-repo session the first "done" report carried a 400 -> 422 regression found only after "지금 코드가 최선이라고 확신해?". Two causes ruled out by measurement: the Claude Code CLI 2.1.327 -> 2.1.332 bump (every behaviour prompt string in the two binaries is identical apart from minified names) and the always-loaded rules (unchanged since 12-02). The output style's rule 12 ("End the reply on `질문:` ... for an outside-visible or irreversible mutation") gave every gray-zone step a question slot. The user's rule: "무조건 이어서 할 수 있는 작업은 이어서 한다. 진짜로 모르는 것만 질문한다." It now lives in `nix/home/configs/.agents/output-manner.md` rules 8 and 12 and in the (ladder) bullet of `nix/home/configs/.agents/AGENTS.md`: a fact one command can check is run, never asked, and an outside-visible mutation the user already ordered is carried out.

## 2026-12-07 -- (state) moves from every directive to a staleness check

The (state) rule made every new directive spend its first tool call on a live remote read, against the harness instruction not to re-derive facts already established. The user proposed: "Check time, if memory become stale, refresh." The rule now re-reads remote state (PR, branch, CI, deploy) before stating or acting on it when the last read is older than 10 minutes or there is none yet; each read notes the time with `date`. The 10-minute threshold is main's default, not the user's number. The user added that they will hint at staleness themselves ("지금은?" and the like), so such a hint makes any read stale. The PR-state incident above stays covered, since a stale or missing read still forces a live query.

## 2026-12-08 -- an API key requested for an MCP server

The `parallel` MCP server did not load in a T3 Code session. Main proposed registering it in T3 Code's MCP list with an `Authorization: Bearer` API key, then opened a `request_secret` card for the key. The user declined the card and said: "API Key는 금지다 시발 하지 말라고 몇번을 말해??? OAuth만 허용한다고". The rule had never been written down, so it is now `(auth)` in `nix/home/configs/.agents/AGENTS.md`: OAuth only, and a server without OAuth is reported, not keyed.

## 2026-12-09 -- one-off functions split out of their only caller

Across work in two app codebases (2026-10 to 11) the user kept inlining helpers that agents had split out of their only caller: "나눈다고 코드 퀄리티가 올라가지 않아 오히려 응집성 떨어지는 게 짜증남". The rule lived only in auto-memory, and the shared rules covered just forwarding wrappers and one-to-four-line fragments, so agents went on extracting single-caller helpers. On 2026-12-09 the user asked: "전체적으로 불필요한 일회용 함수 분할 금지시켜야 할듯". `AGENTS.md` now states it under scope and shape of code, and `style-rules.md` widens "Collapse forwarding layers" to every single-caller function so reviewers report it. Entry points, exports other modules use, and recursion keep their own function.

## 2026-12-15 -- short instructions misread, corrections met with one-token edits

In a design-doc session in a work repo the user asked "이거 서킷브레이커에서 쓴 포맷으로 추정 : ... 해줘", meaning one label/text row `추정 | <their sentence>`. The agent copied the circuit-breaker section's 문제/해결책 pair, wrote its own 문제 sentence, and kept that sentence through four corrections ("\"추정\" 자체가 label이라고", "아까 그게 맞아. 근데 문제 위치에 추정을 적ㅇ라고.", "아니 해결챙기 왜 붙어 \"추정\" 그 자체가 labeled text라니까 ?") because each turn changed only the quoted token ("only change the label", "keeping it as a minimal change" in its reasoning). Earlier in the session "같은 규격으로" had copied a card's content as well as its shape, "의미론을 설명하자" drew a shorter algorithm, "이게" was resolved to a CSS component instead of the page being corrected, every layout change ended "브라우저로 확인하지 않았다" while the dev server was up, and a clarifying question offered only the agent's own framings (answer: the question was wrong). A transcript-wide classification of 1,272 user corrections (another session, same day) put misread requests, ignored instructions, over-design and unverified done-claims among the largest classes, and showed the correction rate rising from about 20% to 30% from the week of 2026-12-08, right after commits `b78bf88`, `05131df` and `25c8266` (2026-12-07) removed "resolve "it" against the session's opening goal" among others; the rise is confounded with that repo moving from code to design docs. Two git-index losses in that repo fed the generalized guard clause: 2026-12-07 a dotfiles-only skill staged 311 files there (fixed by `ead5b55`, skill made repo-local), 2026-12-15 an agent staged unreviewed docs despite the repo's own index rule.

Rules changed, generalized rather than patched per case: the read-back resolves pronouns against the element under discussion and maps notation to slots; (scope) lets the user's words govern the whole corrected element; "Build only from what the user said" makes a borrowed format form-only and any addition a proposal; a correction rebuilds the element from the user's verbatim messages; repository rules outrank global rules and skills; a hook may guard user-owned state; done needs observation at the level the user perceives, and every reachable check runs; output-manner rules 7 and 12 show the whole corrected element and ask once with the literal reading among the options.

## 2026-12-16 -- spec documents unreadable next to another work repo's design docs

The user, in an OIDC spec session in another work repo: "스펙 문서 꼬라지가 읽을 게 못되는데 내가 최근 문서 작업한 걸로부터 핵심 원칙 뽑아서 dotfiles t3 thread 파고 업스트리밍해봐". The bad example is the OIDC spec on a feature branch of that repo: `policy.md` (168 lines) carries background, goals, metrics, a D1-D9 decision table with paragraphs in its cells (12 lines over 400 characters), open questions, flows, 19 acceptance criteria and security on one page; "15분" appears six times across the files; homemade glosses replace industry terms ("출입증" 14 times for access token, "사람 번호" 11 for `sub`, "로그인 유지 정보" 10 for refresh token); there is no figure; `dev.md` runs 319 lines in 12 sections. Its section names match that repo's own spec-skill templates (policy 107 lines, dev 136), so the template's slots shaped it. The good example is another work repo's `docs/human/design/`, built over 2026-12-10..15 under the user's corrections: a VitePress sidebar of 1. 설계 / 2. 구현 / 3. 해설, design sections of one to three sentences with SVG flows, tabs, example cards and `::: warning`, and a commit replacing an evaluation-order paragraph with a one-line link to the implementation page.

The corrections that shaped it, verbatim: "우리는 문서를 설계 - 구현 - 해설 3단 구조로 적을 거야."; "결정을 단순히 나열하는 건 쓸모가 없다. 제대로 정보를 재조직하라."; "여전히 개요부터 틀리셨는데요... 글을 읽는 서사가 없잖냐"; "키는 만들 때 한 번만 보여 준다. … <- 이게 왜 알아야 하는 정보지? 설계라는 토픽을 이해하지 못하시고 계세요;;"; "조직장이 하위 조직 키를 막으려면 … <- 이건 운영의 묘지 왜 이걸 설계에?"; "ALB 같은 것도 구현 디테일이여"; "아직 만들지 않은 것 <- 이건 설계에 있을 내용이 아니죠?"; "다이어그램이랑 아래 표랑 해서 너무 복잡한데 그냥 실제 사례 나열로 규칙을 설명해."; "아이콘만 넣으면 뭐해. 그게 어떻게 기능하는지 시각적으로 표현해야지."; "규칙은 아래 순서로 평가하고, <- 이런 문장이 필요 없이 섹션 순서만 보면 되어야 해"; "동기 요청은 응답 하나로 끝난다 <- 이런 문장이 헤딩이라고 진심으로 생각함?"; "토큰 요청 <- 무엇을 갖고 어떤 표준에 의거해서?" / "표준 링크는 해주고"; "어댑터는 순수하게 변환만 한다. 인증, 정산 등은 외재화한다. <- 이게 핵심이고 나머지 문장 다 곁가지죠?"; "음 우리는 클라이언트가 아니고 메잌, 설계자야. 그게 왜 필요하냐고."

Rules changed, in the articulate skill only (say-it-once, coined labels, cutting what the reader knows and value-only table cells already existed there): `information-design.md` gains the "Layered design doc" type (three layers, design holds guarantees, narrative overview, one core sentence per section), "Show a rule through real cases", "A figure shows how the thing works", a schema-to-form row for conditional rules, and a narrative clause on "Overview first"; `prose.md` gains a topic-name heading exception for design and reference docs, "Section order carries sequence" and "Use the field's standard term and link its standard". That repo's spec template, the producer of the bad shape, is outside this repo and unchanged.

## 2026-12-18 -- a command handed to the user in an untagged fence had no run button

In a work-repo session a hook blocked the agent's `git push`, and the agent handed the command to the user in a fence with no language tag. The user: "저거 bash로 줘봐". Given again in a ```` ```bash ```` fence, the command got a run button in T3 Code, and the user: "run button 생기네 굿~". T3 Code draws the run button only for a fence tagged as shell, so an untagged fence leaves the user to copy the command by hand. The shared rule on commands handed to the user and the Claude rule (approval) now name the ```` ```bash ```` fence and say that its tag gives the run button.

## 2026-12-24 -- the thin harness acted without designing

The day after the 2026-12-23 rebuild (`a8eff5a`), a session in a work repo that began with a question about where one setting goes merged and applied a run of infrastructure PRs, most of them filling a gap the one before had left. For a later request it proposed two workarounds, one of which left the user a list to edit by hand every time, before it reached the design that fixed the cause. "왜" questions were answered with more changes: "아니 테라폼을 왜 고쳐야 하냐고 설명을 해 시발 실행을 하지 말고", "제발 한번에 잘하자", "하 제발 설계라는 걸 하고 제안을 하자 시발 니 멋대로 날뛰어도 되는 안전사옥이 아니에요".

The rebuild had dropped the plan, question and correction rules and kept "답을 정할 만큼 읽었으면 그만 읽고 시작한다". Effort went from `high` to `medium` in the same commit, so the two causes are not separated. The first fix proposed was to wait for the user's yes before structural changes. The user rejected it: "묻지 않고 하긴 해야 해. 근데 시발 생각을 하고 해야지". So the rules ask for thinking before acting and add no new question: walk the finished result through every environment first, fix at the layer that causes the problem, rebuild the design on a correction, and answer a question with an answer.

The same session then repeated the habit the rules were meant to stop. The user cited FrontierCode-AA 2.0 as evidence that raising effort changes little, and the agent answered that it had not checked the figures, although the page was public: "?? 확인을 하세요 시발 답답하게 하네 왜 뇌를 안 써 ?". The old wording, "확인하지 못한 것은 못 했다고 말한다", let an agent say so without trying. It now applies only after a real attempt and has to name what was tried. The figures for Opus 5.6 bear the user out: medium 52.9%, high 53.2%, max 50.9%.

## Rule enforcers

| Rule | Lives in | Enforced by | Incidents |
|---|---|---|---|
| shared-GPU jobs queue on measured free VRAM, util and RAM, never one exclusive lock | the GPU project's own run wrapper (the one path); memory `heavy-runs-memory-capped` | PreToolUse hook in that project (Bash/Agent/SendMessage, denies `flock … .gpu.lock`, names the wrapper) | 2026-11-27 (x2 in one session: owner "잠금을 스마트하게 하자 제발", then GPU at 16% with workers still on flock) |
| agent-device never boots a simulator or emulator and always names its device | `nix/home/configs/claude/hooks/sim-boot-guard.py` | PreToolUse hook (Bash `agent-device`, `mcp__t3-code__device_open`) | 2026-12-02 |
