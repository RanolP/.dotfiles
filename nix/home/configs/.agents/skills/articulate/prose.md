# Prose

Sentence rules for steps 8 and 9 of the articulate skill: the calling session writes with them in step 8, and a goldfish reviews against them in step 9, returning `kind: sentence` findings. The structure is already settled by steps 2-7; these rules change sentences, not the shape.

## Reader stance

- **Referent check** -- flag every noun phrase whose referent the named reader cannot resolve from the text plus what that reader already knows. A name new to that reader gets a one-line definition at first use; a term the reader works with daily gets none, since explaining it to them was marked down. Judge against the reader line, never against an imagined novice.
- **First-read test** -- judge each paragraph as a tired engineer reading it once, with no second pass to recover a meaning.
- **Emphasis economy** -- an exception to a stated invariant gets its own sentence, never a parenthesis; bold that no longer signals importance is decoration; baseline compliance stated as achievement is self-promotion -- cut it or reframe it as defect removal.
- **Rendered text** -- judge what the transport displays: for HTML, the visible text (headings, body, table cells, captions, labels, `alt`, `title`, strings scripts insert).

## Claims

The user wrote these model answers while grading five models blind on 2026-11-25 (`docs/src/model-routing.md`, "Writing"); every rule below is a fault they marked in a losing draft.

- **A problem is where, what it misses, what that allows.** "`daemon/acp-bridge.mjs`에서 `decidePermission`은 agy의 파일 편집만 검사한다. 하지만 셸 `execute` 요청은 조건 없이 허용하기 때문에 샌드박스 탈출이 가능하다." Two sentences; background, history and a restated mechanism go.
- **Name the one cause.** "`~/.codex/config.toml`에 `max_depth = 2`가 명시되어 하위 에이전트를 쓸 수 있다." A second setting that does not cause the problem (`default_subagent_model`) stays out.
- **A consequence nobody observed is a possibility.** "메인 세션이 모르는 작업이 넘어갈 수 있다", not "넘어간다".
- **A fix is the action plus its purpose, in one line.** "agy의 셸 실행과 파일 편집을 거부하고, 읽기/리뷰에만 쓴다." State the new behavior; a before -> after comparison of the same setting was marked down.
- **Every sentence has a purpose.** Write each sentence for the reader action articulate step 3 named for its datum, in the form that action calls for; a sentence that only describes a state the reader does nothing about is cut ("어쩌라고?").
- **Say it once.** A sentence that repeats an earlier section under a new heading ("채택 근거" restating the problem and fix) goes, together with the heading.
- **Only what answers the text's question.** A change that solves none of the stated problems ("기본 구현자" swapped in a permissions PR) leaves the text: "문제랑 동떨어진 해결책". When that change still ships with the text (it sits in the same diff), tell the commissioner in the chat reply that it needs its own PR or message.
- **Fold the evidence in; never comment on it.** A claim missing its basis gets the basis written into the sentence (the file, the number, the command), or the claim goes. A line such as "근거 없는 서술" or "(unverified)" addressed to the reader is the author's note left on the page.
- **Write to the named reader, about the subject.** Explain nothing that reader already knows, and never describe the text to its own reader ("이 절은 ...를 설명한다"); "누구한테 설명하세요...?" was the verdict.
- **Describe a property, not a directive.** This governs a message shared with a team; a warning addressed to the one person who decides names what they do. A team message states what a thing is like ("싸지만 도구 고장을 보고하지 않는 경향이 있다"), not what readers should do ("확인하자"), and the reader draws the action from the property. This holds even when the facts carry the author's proposal or request: in the 2026-11-25 test the facts said "확인하자고 제안한다" and "맡기지 말자고 요청한다", and the drafts that wrote those as 확인하자 or as requests were failed ("왜 요청을 하고 있음???"), while one that only said a proposal exists passed.
- **Open dry on the fact.** The first sentence is the fact itself ("11월 25일 ... 모델 카드를 비교했다."), not an announcement of what follows ("...두 가지와 참고 하나를 공유합니다").
- **A heading or lead sentence carries the conclusion.** "구현은 gpt-6.1-sol이 맡는다", not "구현자 선택 기준"; criteria without the verdict leave "그래서 결론이 뭔데?". In a design or reference doc the heading is the topic's name and the lead sentence carries the conclusion: "### 동기" over "동기 요청은 응답 하나로 끝난다" ("이런 문장이 헤딩이라고 진심으로 생각함?").
- **Section order carries sequence.** When rules apply in order, write the sections in that order and drop the sentence announcing it ("규칙은 아래 순서로 평가하고, <- 이런 문장이 필요 없이 섹션 순서만 보면 되어야 해").

## Language routing

- **English** -- the caller runs `slopless <file>` (or `slopless --stdin --stdin-filename <name>`; for HTML, the extracted visible text) before the review and fixes its findings; exit `1` means findings, not failure. Then Rules 2, 3 and 5.
- **Korean (한국어)** -- detect AI tells and 번역체 (translationese -- English-shaped Korean) span by span, then Rules 2, 3, 4 and 5.
- **Mixed** -- both, findings segmented by language.

## Rule 2 -- Sentence order (given -> new)

Source: Gopen & Swan, "The Science of Scientific Writing", *American Scientist* 78 (1990). Applies to English and Korean alike.

- **Topic position holds the given.** Begin each sentence with information the reader already has -- from the previous sentence or the text so far.
- **Stress position holds the new.** End the sentence with the new information to emphasize, so one sentence's end becomes the next sentence's start.
- **Subject and verb close and early.** Keep the verb near its subject and near the front (in Korean, keep the subject near the predicate and the clauses before it short).
- **Action in the verb.** "we measured latency", not "a measurement of latency was performed".

A finding for this rule shows the reordered sentence.

## Rule 3 -- Sentence craft

Write each sentence to be read once.

- **Compact** -- cut words that carry no information ("To use this feature, install the package first.").
- **Concrete** -- specifics over vague qualifiers ("cuts cold-start latency from ~800ms to ~120ms", not "significantly improves performance").
- **Consistent** -- one term per concept, one format per repeated element.
- **Clear subject, active voice** -- name who does what.
- **One idea per sentence** -- split sentences that chain claims with "and"/"but", and a sentence carrying more than two commas.
- **Specific to this project** -- cut a sentence that would read unchanged in another project's docs, and a closing line that only sums up ("the rest follows", "it all falls out").

For English text, three more checks:

- **Google developer documentation style mechanics** -- the condition comes before the instruction; a procedure carries no "simply", "easy" or "quickly"; link text says where the link goes; headings are sentence case with one h1 and no skipped level; a list is introduced by a complete sentence; series take the serial comma; "etc." is replaced by the full list or "such as".
- **Procedures follow ASD-STE100 (Simplified Technical English)** -- in a how-to, runbook or install steps, each sentence carries one action in at most about 20 words, a warning sits before the step it guards, and one action keeps one verb throughout.
- **Global English for non-native readers** -- "only" and "not" sit next to the word they modify; a string of three or more nouns is broken up with a preposition; every "it", "this" and "which" points at one noun, never a whole clause; "that" stays in where it marks a clause; slashes and "(s)" become words; idioms and Latin abbreviations (e.g., i.e.) become plain words.

## Rule 4 -- Korean prose (한국어 문서)

- **Active, compact Korean over 번역체.** Rewrite overused "~되어진다", "~에 의해", "~에 대해": "이 함수가 데이터를 처리한다."
- **Plain native Korean over needless 한자어 (Sino-Korean vocabulary) and 외래어 (foreign loanwords)**, keeping settled technical terms (캐시, 토큰, 빌드) as they are.
- **Name the subject explicitly.** An ambiguous actor invites misreading.
- **Uniform 조사 (case particles) and 어미 (verb endings)** -- one register per document, "~합니다" or "~한다".
- **Roman script and code identifiers stay in their original form** -- `useState`, never "유즈스테이트".
- **Write what a developer would say aloud to a colleague.** Replace metaphor and personification (`~가 산다`, `~를 진다`, `자를 댄다`) with the actor plus what it does: "`<useXxxEntry>`가 연령제한 숨김 판정도 한다", not "숨김은 `<useXxxEntry>` 안에만 산다". Turn a sentence that circles through a negated subject into what must happen for what result: "데이터 자체를 없애야 슬롯이 사라진다", not "행은 노출 판정을 스스로 하지 않는다". A sentence first thought in English and then carried over reads as 번역체 even when every word is Korean, and the reader snags on the sentence before the content.

## Rule 5 -- Labels, jargon and compression

Each rule was earned by a real review:

- **Define a label at or before its first use.** Session-coined letter labels ("Option A/B"), coined terms ("신원 블로커") and role abstractions ("정책 평면") mean nothing to a cold reader. Introduce the alternatives first, then the decision; prefer real names over letters. A coined term that must exist gets an inline definition at first use, plus a bottom glossary entry if used repeatedly.
- **Use the field's standard term and link its standard.** "액세스 토큰", "refresh token", "OAuth 2 Client Credentials" with a link to the spec, never a homemade gloss ("출입증", "사람 번호", "로그인 유지 정보"); a protocol step names what it carries and the standard it follows ("토큰 요청 <- 무엇을 갖고 어떤 표준에 의거해서?").
- **Describe the mechanism instead of naming the pattern.** "점진적으로 적용한다. 한 번에 갈아엎지 않고 하나씩 옮긴다" beats "Strangler Fig 패턴으로 간다".
- **Concrete duties over abstract role-words.** "controller가 신원 확인·권한 검사·감사를 맡는다", not "controller가 정책 평면을 맡는다".
- **Complete sentences; brevity from structure.** Em-dash/middot/arrow chains and "X = Y" noun fragments make the reader decompress -- telegraphic compression is not concision. One topic per bullet line, elaboration one level down as a sub-list.
- **Literal nouns over metaphor nouns.** In English text, flag substrate, wedge, vector, nexus, primitive, harness, surface, scaffolding, paradigm, ratchet, north star and flywheel used as a metaphor, and suggest the literal noun for the thing meant ("the CLI and the settings page", not "both surfaces"). The same word stays when it is the literal technical term (a test harness, a GPU vector).
- **Cut meta-narration.** A sentence like "현재 상태는 `지금 구조` 절에 있다" repeats what headings already say.

## Accuracy

Every command, signature, type, default and version claim is verified against source; flag each one the text does not back and the reviewer cannot confirm.

## Severity

- `high` -- the reader misreads or cannot resolve the sentence (an undefined label, a wrong fact, an ambiguous referent), or a Claims rule is broken (a restated section, an off-question item, a directive in place of a property).
- `medium` -- the reader understands after a second read (order, 번역체, telegraphic compression).
- `low` -- polish (a word choice, a mechanics slip).
---

*Rules 3, 4 and 5 are adapted from [toss/technical-writing](https://github.com/toss/technical-writing) ("개발자를 위한 글쓰기 기본기", technical-writing.dev), licensed CC BY-NC-SA 4.0, and shared under the same license.*
