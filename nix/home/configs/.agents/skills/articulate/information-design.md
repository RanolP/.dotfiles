# Information design

Structure knowledge for steps 2-6 of the articulate skill: which document type the text is, how a page is organized, and which form each part of the schema takes.

## Document types

One dominant type per text; a text that needs two types is two documents linked to each other.

### Tutorial -- "teach me to do this, step by step"

- Shape: a concrete, runnable end-to-end path, one happy path only. Start from a clean state the reader can actually reach, and say what that state is. Every step is verifiable ("you should now see X"), no step depends on knowledge not yet given, and it ends with a working result the reader can confirm.
- Watch for: option branches ("or, if you prefer Y...") -- cut them or move them to a linked how-to; steps that silently assume installed tools or prior configuration; theory taught mid-step -- link a concept doc instead.

### Concept / explanation -- "help me understand why/how it works"

- Shape: open with why the topic matters to this reader, then the mental model before the mechanics. Build each concept on the previous one, with no forward references to ideas not yet introduced. Use analogies and diagrams for structure prose can't carry. Separate "what it does" from "why it's designed this way", and take a position on the design: the constraint that forced it and the alternative it beat. A reference states facts only.
- A "how does X work" answer runs Overview / How it works / Where things live (`file:line`) / Gotchas.
- Watch for: how-to drift (explaining turns into instructing -- explain, and link a how-to for the task); mechanics before model; unearned abstraction -- every abstract claim gets a concrete example.

### How-to -- "I have a specific task -- unblock me"

- Shape: the title names the exact problem; preconditions come up front. The shortest correct path comes first, assuming the reader knows the domain. Alternatives and trade-offs come only after the main path. Error-prone steps show exact commands and expected output, and name the failure modes.
- Watch for: tutorial drift (teaching instead of unblocking); a "main path" that secretly branches -- pick one and demote the rest; preconditions discovered halfway through.

### Reference -- "let me look up an exact fact"

- Shape: structured for scanning -- tables, signatures, one uniform entry layout, no narration. Complete coverage of the surface, since a reference with holes is worse than none. Types, signatures and defaults verified against source, not memory. Examples for non-obvious entries only.
- Watch for: opinion or tutorial drift ("you probably want..."); entry structure that varies between items; unverified defaults and version claims.

### Status / design -- PR body, issue body, ADR, design doc -- "what's the state, what was decided, and why"

- Shape, as the user wrote the model answer in the 2026-11-25 blind writing test (`docs/src/model-routing.md`, "Writing"):
  1. An opening of one to three sentences with no heading of its own: what changes and why, for this reader. A heading named 현황 (current state) above it was marked down.
  2. **문제 상황** (the problem) -- one `###` per problem, each at most two sentences: where it sits (file, function, setting), what it does or misses, and what that lets happen. The model answer: "`daemon/acp-bridge.mjs`에서 `decidePermission`은 agy의 파일 편집만 검사한다. 하지만 셸 `execute` 요청은 조건 없이 허용하기 때문에 샌드박스 탈출이 가능하다." Five drafts at 383-750 characters all failed against its 85.
  3. **해결 방안** (the fix) -- one line per action, each naming the action and its purpose: "agy의 셸 실행과 파일 편집을 거부하고, 읽기/리뷰에만 쓴다." Only actions that answer a problem above; a change that answers none goes to its own text.
  4. **검증** (verification) -- what was checked and what it showed. "진행 상황" (progress) reads as a diary; 검증, 자가검수 and 체크리스트 are the names.
  5. Appendices after a divider: deferred plans, references, glossary.
- A design doc that weighed alternatives names the rejected one and its deciding reason in one line under 해결 방안. A separate 채택 근거 (rationale) section, or 채택/보류 marks in headings, only repeats what the problem and the fix already said; every draft that had one was failed.
- The glossary is a footnote: at the bottom, unannounced -- the document opens with content, never a term table or "용어는 아래에 있다".
- State uses checkboxes where the transport has them: done `- [x]`, remaining `- [ ]`, deferred plans also `- [ ]` so they stay trackable.
- Watch for: a body that is one telegraphic term-dump ("X = Y" fragments, undefined labels like "Option A", pattern name-drops, glossary-first ordering -- see `prose.md`); status lines mixing done and pending in one sentence -- split them into the checklist; a deferred plan styled like the adopted one -- gate it visibly ("재검토 조건 충족 시").
- A repo template overrides this order: keep its headers verbatim and fit the sections under them (`github-master` skill, `guides/pr.md`).

### Layered design doc -- a system's docs site -- "what does this system guarantee"

A PR, ADR or one-off design note is Status / design above; a system documented for the long run is this type.

- Shape: three layers, each a sidebar group -- 1. 설계 (design: the rules the system keeps), 2. 구현 (implementation: what the code does now, with the reference under it), 3. 해설 (explanation: why it is so). One topic gets a page of the same name in each layer it needs, and a design sentence that would need detail links to that page.
- The design layer's reader is the system's designer ("우리는 클라이언트가 아니고 메잌, 설계자야"). It holds what is guaranteed, to whom, under which condition. Values (lifetimes, limits), error codes, request and response shapes, infrastructure (load balancer, binary), local and e2e setup, operating tactics ("조직장이 하위 조직 키를 막으려면") and unbuilt work ("아직 만들지 않은 것") go to 구현 or its reference, leaving one link line: "<그룹>의 평가 우선순위는 [구현](...)을 확인하라."
- The overview is a narrative: what the system is and what it gives, in one sentence, then the flow picture, then what that flow makes possible. The user's model answer: "<제품>은 AI Gateway로, 어떤 Provider든 기존에 쓰던 SDK로 편하게 부를 수 있다. {diagram} 위와 같은 흐름으로, (1) 키 관리 (2) 예산 설정 및 정산 (3) 통계 분석이 가능하다." A list of decisions is not an overview ("결정을 단순히 나열하는 건 쓸모가 없다").
- A section is its one core sentence plus the examples that show it; a sentence that core sentence already implies goes ("어댑터는 순수하게 변환만 한다. 인증, 정산 등은 외재화한다. <- 이게 핵심이고 나머지 문장 다 곁가지죠?").
- Watch for: one page carrying background, goals, a decision table, acceptance criteria and security together (the 2026-12 OIDC `policy.md`, 168 lines, with whole paragraphs in decision-table cells) -- split it by layer; a value repeated across pages (its "15분" six times) -- it lives once, in 구현.

### Bug report and proposed-design pages

The design-review gallery follows its own skill instead.

- Lead with numbered, one-line reproduction conditions (R1, R2: screen, action, browser, trigger expression, measured symptom, devices checked), then numbered to-be items (T1, T2) tagged [확정] (settled), [필수] (required) or [결정 필요] (decision needed), the last with each candidate's numbers.
- Draw each as-is and to-be screen as an SVG built from the source's style values (size, spacing, token colors, alignment), and leave background, fix history, diffs and capture sections out.
- When a draft needs a capture for review, render it as local HTML showing current and proposed side by side, light theme forced and only the requested figure area kept, through a capture copy that injects `data-theme="light"` and hides the surrounding elements.

## Rule 1 -- Information architecture

1. **One thing per page.** A page answers one question; "Also, ..." signals a second page.
2. **Overview first.** Open with what this is, who it's for, and what the reader can do after, told as a narrative the reader follows rather than a list of decisions ("글을 읽는 서사가 없잖냐").
3. **Predictable.** Conventional section order, names and structure for the type; surprise is friction.
4. **Value first.** The most useful information leads the page and each section; caveats and background come later.
5. **Headings carry the outline.** The doc is understandable from headings alone; make them specific and parallel.
6. **Detail where it counts.** Slow down on error-prone steps: exact command, expected output, failure modes.

## Structure rules

Each rule was earned by a real review.

- **A mapping is a table; a flow is block coding; a structure is SVG.** A one-to-one mapping (task -> agent, setting -> effect) is a table, opened before the prose that justifies it; drawing it as a flow was marked "과해" (overdone) in the 2026-11-25 test while the summary table won. A procedure the reader steps through, with real branches, is a Scratch-style indented text tree in a plain fence -- `⚑ 사용자 입력이 들어오면`, then `┣━ 만약 〈조건〉이면` / `┃    ┗━ 동작`, one `→ 결과` line per branch value -- and it replaces both the flowchart and a table restating the same branches. A structure picture is an SVG drawn by hand from coordinates (rendered to PNG where the transport cannot show inline SVG). Mermaid's auto-layout places nodes where the reader does not expect them, so the reader follows a block-coding tree faster than the same flow as a chart.
- **Show a design's direction, not its code.** A design explanation or old-vs-new comparison gives each side as short 개조식 (terse bullet-point) lines plus a diagram of what moved where; code appears only when a signature is itself the idea, at 1-3 lines. The exception is a summary section: one real old/new code pair per advantage, 4-10 lines a side (the matching `git diff -U1` hunk when it is one file), with only the point lines highlighted, because an abstract label such as "슬롯 둘 + seq" conveys nothing.
- **A planning or handoff doc holds only what to do**: next steps, eventual work, and failed approaches with the reason each failed. Current state goes stale on the next commit, git log already holds what was done, and the code is the source of truth for structure, so "Current State", "What Was Done" and "Key Files" sections are cut.
- **User-facing copy starts from the reader's persona.** Onboarding pages, reports and any screen an end user reads say what that reader can ask for, what happens on their side in plain words, and one easy next action; the system's own name, internal skill names and harness jargon come out. A non-engineer gets a sentence to paste back to Claude instead of a shell command, and each message is written for its own case rather than filled into a `"{X} 항목이 실패했어요"` template.
- **Show a flow or a mapping.** A 3+ step flow or a source -> generated mapping gets a table, a tree or a code pair rather than a paragraph. A before -> after pair appears only when the reader must act on the difference (migrate a call site, change a config); a PR or design text states the new behavior, since drafts that compared before and after were marked down.
- **Show a rule through real cases.** A rule with conditions is a run of concrete cases, each case a sentence with its conditions marked as tags ("문장형 나열이되, 각 조건을 tag처럼 표시해서 복잡하지 않은척하자"), or example cards and tabs; an abstract rule table and a diagram of the same rule together were "너무 복잡한데 그냥 실제 사례 나열로 규칙을 설명해".
- **A figure shows how the thing works.** Draw the behavior: a simplified version of the real screen beats an icon for it ("Statistics는 오히려 아이콘이 아니라 실제로 볼 대시보드를 약간 단순화해 넣는 게 낫죠?"), and a figure that adds nothing to the sentence beside it goes ("다이어그램이 도움이 안되는데 왜 넣어").
- **A table cell holds a value, not a paragraph.** A cell is a word, a number, an identifier or a short phrase; a row whose cells are sentences is a list of paragraphs, and a column whose cells are mostly "없다" goes. The 2026-11-30 evaluation page put two-sentence cells in a before/now table and a "rebuild 영향" column reading "없다." three times.
- **Use the transport's affordances.** A capability the transport file lists (task-list checkboxes, collapsible sections, callouts) carries its structure, so the prose does not have to.

## One label per thing

This section overrides the caption, label and figcaption advice in the built-in `artifact-design` and `artifact-diagramming` skills and in the `visual-explainer` skill. A second label tells the reader the first one did not land, and small muted text still costs them a read.

- Give each heading, card, number and figure exactly one label. When it needs a note to be understood, rewrite the label until it carries the meaning alone.
- Start each section with its heading; a category word above it (an eyebrow) is a second label.
- Give each datum the prominence its articulate step-3 action earns; a line styled like what the reader must act on costs the same read whatever it says.
- Write a figcaption or an edge label only for a fact the picture cannot show by itself: an arrow label stays when it names a distinct relation ("retries on 5xx"), and goes when it restates the nodes it joins.
- Put explanation in body text in the normal text color. Keep muted or small text for secondary metadata the reader acts on (a unit, a date, a source link).
- Before rendering, hide every muted or small line in your head: delete each one that is not a unit, a date, a source link or a scope statement when the page still makes sense without it.

## Schema to form

Pick the form from the schema's shape and the transport's capabilities; each row is a starting idea for a step-6 draft, not the only one.

| Schema shape | Form when the capability exists | Fallback |
|---|---|---|
| entities x shared attributes (3+ columns, a different kind of thing per row) | table | one block per entity with the same attribute order |
| one value changing (A to B) | one `A -> B (-N%p)` line | the same line |
| ordered events in time | timeline or numbered list | numbered list |
| steps the reader performs | numbered steps, each with its expected result | numbered steps |
| branches, conditions | block-coding tree in a plain fence | the same tree |
| a rule with conditions (who may do what) | concrete cases as sentences with condition tags, example cards or tabs | a list of case sentences |
| part / whole, containment | nested list, or an SVG diagram of what sits inside what | nested list |
| cause -> forced actions | the cause as a parent item, each action as a sub-item | the same nesting |
| quantities compared across many items | chart (SVG) | sorted table or sorted list |
| done / to do / won't do | task-list checkboxes | three labelled lists |
| one claim with its reason | a sentence | a sentence |
---

*The document types, Rule 1 and the structure rules are adapted from [toss/technical-writing](https://github.com/toss/technical-writing) ("개발자를 위한 글쓰기 기본기", technical-writing.dev), licensed CC BY-NC-SA 4.0, and shared under the same license.*
