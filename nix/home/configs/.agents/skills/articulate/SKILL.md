---
name: articulate
description: Turn what we have (facts, findings, a design, a status) into text a reader other than the author opens -- a GitHub PR or issue body, Vitepress docs, a Claude Artifact page, a Slack message, a README, release notes. Designs the information first (data and schema, cut, components), then picks a rendering per component from the transport's capabilities, then renders and reviews the sentences. Use BEFORE drafting any such text.
---

# articulate

Information design comes before wording. Each step below produces one written artifact the next step consumes; keep them in the scratchpad so a goldfish brief can quote them exactly.

## 1. Transport, reader, task

Write one line: the transport, the reader, what that reader already knows (a spec they wrote, a system they run daily), and the decision or action the reader takes once they finish the text.

- A transport is the place the reader opens the text: GitHub PR body, Vitepress docs, Claude Artifact, Slack message. Markdown is a syntax several transports accept and each renders differently, so it is never the transport.
- Load the transport's capability file from `transports/`: [github-pr-body](transports/github-pr-body.md), [vitepress-docs](transports/vitepress-docs.md), [claude-artifact](transports/claude-artifact.md), [slack-message](transports/slack-message.md). For a transport with no file, write `transports/<transport>.md` first, in the same form: what it can do ("can emphasize", "can make a table"), what it lacks, and the installed source each line came from, marking a line taken from memory "(unverified)".

## 2. What we have: data, then schema

The calling session writes this itself, because it holds the facts. Write two separate blocks:

- **Data** -- the values and facts, each with its concrete number, identifier or quote.
- **Schema** -- the shape of that data: the entities, each entity's attributes, cardinality (one, few, many), order (sequence, rank, time), and relations (comparison, causation, containment, branching, before/after).

When the input is prose (a chat summary, notes, a user's paragraph), extract the structure it implies; the order the facts arrived in is the author's order, not the reader's. A comparison, a sequence, a cause and effect and a part/whole relation each become explicit schema.

Worked example. Prose input: "We tried Redis first but its eviction dropped sessions under load, so we moved to Postgres, which is slower (p99 40ms vs 8ms) but never loses a row; Memcached was ruled out early because it has no persistence."

```
Data
  Redis:     p99 8ms;  loses sessions under load (eviction); tried first; rejected
  Postgres:  p99 40ms; loses no rows;                       adopted
  Memcached: no persistence;                                ruled out before trial
Schema
  entity  session store (3 candidates)
  attrs   p99 latency (ms), durability (loses data? why), outcome (adopted/rejected/ruled out)
  rel     comparison across candidates on the same attributes
  rel     causation: durability failure -> rejection
  order   trial order is process history; the reader's order is outcome
```

The prose read as a story; the schema shows a 3 x 3 comparison whose deciding attribute is durability.

## 3. Cut to the reader's task

Keep only what the reader's task in step 1 needs. Too much information is the failure this step exists to prevent; the cut happens here, in the data and schema, before any wording. Put every datum through two questions and cut it on either: would the reader decide or act differently without it, and does the reader already know it? A report to the person who wrote the spec does not explain the spec back to them; the 2026-11-30 evaluation page spent a 7-row table restating the user's own design to the user, and its cut log read "Cut: nothing else of subject content".

- Name, for every datum that survives the two questions, the concrete thing this reader does with it -- in your own words, for this reader and this text ("rebuild 전에 커밋한다", "codex 쪽 정리를 따로 맡길지 정한다") -- and let that action decide how the datum is written and where it sits. A datum whose action you cannot name is not written, and neither is one whose only action is "might look it up later": a reference block of passed checks, edited line numbers and unverified details "대체로 도움이 안되는 거 같은데" (the user, 2026-11-30). Keep such a datum only when you can name the moment the reader looks it up and no other place (the diff, git log, the file itself) already holds it. The user's rule (2026-11-30), on a page line that only described a state ("codex 쪽 prose-editor 참조 2곳은 그대로 남았다" -- "어쩌라고?"): "서술하지 말고 행위를 떠올려라 ... 모든 문장은 목적이 있어야 한다". The user's own examples of action -> form, which illustrate the judgment rather than bound it: 무시한다 -> 애초에 적지 않는다; 경고한다 -> 경고에 알맞게 다시 쓴다; 참고한다 -> 중요한 사항이 아니니 dim, group it. Reducing every datum to a fixed set of labels was faulted the same day: "정해진 세트만 쓸 거면 니가 decision 모델보다 나을 게 뭐냐".
- The decision the reader makes is answered first, as a sentence, before any supporting detail: "지금 rebuild하면 실패할 수 있다: 새 파일 8개가 git에 없어 빌드에서 빠진다." A page that lists every state and leaves the verdict to the reader has not cut.
- How a fact was checked is process; what the check showed is subject. "vitepress 1.6.4 플러그인과 대조했다", "검색하니" go; "`[[toc]]` 문법은 확인되지 않았다" stays when it changes the decision.

- A process fact -- how the work was done, failed lookups, tools, agents, sessions, local paths, coverage of the author's own effort -- leaves the data. Send it to the chat reply when the commissioner needs it. A page written from inside the work once published "판정하지 못한 3개(...)는 상점 데이터가 없어서 빠졌어요", a 해요체 (polite chat register) coverage note to the commissioner, to readers who never saw the work.
- A scope boundary that changes what the reader can conclude stays, as a fact about the subject ("covers PC titles only", "prices as of 2026-10-16").
- A detail spent on a decision this text does not make goes; each decision this text does make keeps its reason.
- A change keeps its consequence for the reader ("change -> what this means for you"), and a bug keeps its concrete failure mode.
- One label per thing: each entity, heading, number and figure gets one name. When something needs a note to be understood, change its name in the data until it carries the meaning alone ([information-design.md](information-design.md), "One label per thing").

## 4. Components from the schema

The document type's section order from [information-design.md](information-design.md) holds, and the step-3 actions decide what enters each section, in what order, and how prominent it is: what the reader decides on leads. Then draw the component boundaries where the schema already divides: one component per entity group, per relation the reader acts on, or per ordered sequence. Name each component and list the data it holds. [information-design.md](information-design.md) holds the document types, the section order for status and design texts, and the schema-to-form map.

## 5. Goldfish exam on the structure

The goldfish never sees the original; it takes an exam written from it. The user's design (2026-11-30): "goldfish가 시험을 보게 하는거지. what-we-have로 낸 시험."

1. Write the exam from the what-we-have and the step-1 task: 3-8 questions this reader must answer to take their decision or action, phrased the way the reader would ask them ("지금 rebuild해도 되나? 안 되면 왜?", "rebuild 전에 내가 할 일은?"), never in the wording of the answer. Keep the answer key, each answer citing the what-we-have line it comes from, in the scratchpad.
2. Spawn `subagent_type: "goldfish"` with `kind: structure` and only three inputs: the step-1 reader and task line, the restructured block, and the exam questions. The restructured block is one text: the cut data as named bullets, the schema, and the components, each component citing data by those names, since the goldfish never sees the step-2 ids. The original and the answer key stay with you.
3. Grade the answers against the key:
   - a wrong or "not in the text" answer -- the datum is missing or unclear; restore or rename it.
   - a right answer pieced together from distant components -- the boundary or order is wrong; regroup.
   - a component no question drew on -- the reader's task does not use it; cut it unless you can name the question it answers that the exam missed, and then add that question.
4. Check each of the goldfish's own findings against the step-3 cut, rejecting one that undoes a cut made on the two questions and logging why.

Revise, then spawn a fresh goldfish with the revised structure and the same exam. Stop at the first round where every answer is right: apply that round's findings that pass the check in 4 without another round, since each fresh goldfish raises new findings and the loop never runs dry on them (the 2026-11-30 run answered 8/8 from round 1 and still drew 6, 7 and 7 findings). After 3 rounds with a wrong answer left, carry it into the chat reply.

## 6. Draft 2-4 renderings

Using the capability file from step 1, draft 2-4 renderings of the whole text. Each draft keeps the step-4 component boundaries and takes a separate idea for every component (a table, a timeline, a diagram, a block-coding tree, a checklist, sentences, a callout); two drafts that differ only in wording count as one. Give each draft an id (D1, D2, ...) and lay it out component by component.

## 7. Goldfish picks per component

Spawn `goldfish` with `kind: pick` and only three inputs: the step-1 reader and task line, the capability list, and the drafts laid out component by component. It returns one chosen draft id per component.

## 8. Render

Read [prose.md](prose.md) in full first, then assemble the picked rendering of each component into the real text in the transport's syntax, writing every sentence to its Claims rules and applying the transport file's mechanics (an Artifact page also loads the `artifact-design` skill for its page contract). The sentence review in step 9 catches what slips; it is not where the sentences are first made right.

## 9. Sentence review

Spawn `goldfish` with `kind: sentence`, the step-1 reader and task line, the rendered text (or its file path) and the absolute path of this skill's [prose.md](prose.md). A goldfish reviews because it has never seen the work, so it reads every sentence the way the outside reader will. For English text, run `slopless` on the rendered text yourself first (goldfish has no shell) and fix its findings before the spawn. Apply each `high` and `medium` finding that the step-2 data can satisfy; one that needs a fact the data lacks goes to the chat reply. A finding that undoes an earlier round's applied fix, or that adds or removes a component, is rejected and logged: the sentence review changes sentences, and the structure is settled by step 7. Deliver once a round returns no `high` finding, or after 3 rounds with the remaining findings named in the chat reply.

Every process fact from step 3 and every finding left open goes into the chat reply, never into the text.

## New API, CLI or package

For a new shared API, CLI or package, write its usage README or tutorial, with real call examples, before the implementation, and agree it with the user. An awkward call shows up in an example while it is still cheap to change, and the examples then serve as the acceptance check the implementation must pass.
