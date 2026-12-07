---
name: github-master
description: Disciplined GitHub workflow via the gh CLI. Lean router — per-command guides in guides/ (pr.md — PR template detection and filling, Korean 한다체 body, issue-closing keywords; issue.md — issue scoping and writing); read the matching guide before a mutating gh pr / gh issue command. Use when creating or updating pull requests, searching or triaging issues, or working with gh.
---

# GitHub master

Apply when working with GitHub PRs/issues through `gh`. Defers to `git-master` for all commit/branch/push mechanics and respects the `claude/*` push rule.

Per-command guides live in `guides/`; read the matching guide before a mutating `gh pr` / `gh issue` command:

- `guides/pr.md` — PR template detection/filling (gh does NOT auto-apply it), title rules, Korean body (background 개요, `영역 라벨: 한 문장` items in complete 한다체 sentences) + inline prose rules, issue-closing keywords, hygiene.
- `guides/issue.md` — finding/scoping issues, issue templates, writing issues and comments.
- `guides/babysit.md` — after a PR is open: drive it to merge-ready (conflicts, then review threads, then CI), triage bot review findings against the code. Read it when asked to watch, babysit, or answer review on a PR.
- `guides/shipping.md` — verdicts tied to a patch (patch-id across rebases), when a trunk move forces a re-test, and landing a stack bottom-up through its verified run. Read it when asked to land or merge a PR or a stack.
- `scripts/watch-pr` — read-only PR and stack status watcher: one JSON verdict per poll, one exit code per blocker. `guides/babysit.md` documents it.

## Reading live state (the (state) rule)

When a read of remote state is stale (older than 10 minutes, none yet this session, or the user hints the state moved, such as "지금은?"), re-read the live state of every repo the work spans before stating or acting on it, scoped to the question rather than to you -- every author and bot, open and just merged:

- `gh pr list -R <repo> --state all --search sort:updated-desc`
- `git fetch`, then `git log origin/<base>`
- per PR you will name: `gh pr view <n> --json isDraft,labels,mergeable,mergeStateStatus` and `gh pr checks <n>`

Re-query a field reading `UNKNOWN` or pending until it resolves, and state each PR's state only as that output shows it.

If the hook just injected a guide, follow the injected text — no need to re-read the files.

---

*Distilled from [gh CLI docs](https://cli.github.com/manual/), [GitHub linking-issues docs](https://docs.github.com/issues), and toss/technical-writing Korean rules. Defers to `git-master` for git mechanics.*
