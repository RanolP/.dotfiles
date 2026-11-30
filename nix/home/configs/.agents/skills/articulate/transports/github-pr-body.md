# GitHub PR body

Sources: `github-master` skill, `guides/pr.md`, `guides/issue.md`, `guides/pr-body-examples.md`. An issue body has the same capabilities. Lines marked "(unverified)" come from memory, not an installed file.

## Can

- can follow a repo template: its `##` headers stay verbatim, extra structure goes in as `###` under them.
- can mark a unit's start: `###` sub-headers, a bold prefix such as `**[BREAKING]**`, an area label such as `JS → Native:` before an item's sentence, a label prefix such as `증거:`.
- can nest: indented sub-items hang consequences under their cause.
- can track state with task-list checkboxes (`- [x]` / `- [ ]`); GitHub shows the progress in the issue list.
- can make a table (it earns its place from three columns up, with a different kind of thing per row).
- can show code and a block-coding tree in a plain fence.
- can show an image: a screenshot, or a hand-drawn SVG rendered to PNG, placed inside the item it belongs to.
- can link: a bare `#N` renders the issue title, a closing keyword (`Fixes #12`) closes the issue on merge into the default branch, a bare ticket key auto-links where the repo has an autolink and renders the card title.
- can emphasize with bold.
- can fold detail behind `<details><summary>` (unverified).
- can show a callout with `> [!NOTE]` / `> [!WARNING]` (unverified).

## Lacks

- lacks room: about 25 lines; evidence logs, run histories and long tables go in a PR comment the body links to.
- lacks inline SVG; a picture is an uploaded image (unverified).
- lacks a safe diagram renderer: a fence that fails to parse shows only "Unable to render rich display", and mermaid's auto-layout reads poorly, so render-check every fence.
- lacks a reason to restate what the platform renders: the commit list, the issue title beside `#N`, a Figma design.

## Mechanics

`gh pr create --body-file <file>` does not apply the repo template; fill it yourself (`guides/pr.md`). Korean bodies are complete 한다체 sentences.
