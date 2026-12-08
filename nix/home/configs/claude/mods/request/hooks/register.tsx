import { update } from 'claude-code'
import type { EngineInterface, Register, ToolSpec } from 'claude-code'
import type { Alternative, ApprovalRequest, ExecResult } from '../types'

const REQUESTS = { plugin: 'request', key: 'requests' } as const
const TURN = { plugin: 'request', key: 'turnId' } as const

export const RAISE_TOOL = 'mcp__request__raise_approval_request'
// $.process.run's ceiling; an escalated command is often the long one.
export const TIMEOUT_MS = 600_000
// Per stream, in characters, as the model receives it (the Bash tool's own cap).
export const OUTPUT_CAP = 30_000

const TOOLS = [
  {
    name: 'raise_approval_request',
    description: [
      'Raise one shell command that needs the user\'s approval before it runs, when that command is the only correct way to do the work: a Bash call the auto-mode permission classifier denied, a command a codex worker\'s sandbox blocked, or one the rules say to ask before running (a heavy build, an emulator, a container run, a GUI app launch). Raise it in place of asking in chat; the user approves it in one step.',
      'A review dialog opens for the user at once, as AskUserQuestion does, and the call returns with a request id (R<n>) once they answer or dismiss it; dismissed, the request waits in the approval band above their prompt (or /approvals), so keep working on what does not depend on it. On approval this tool\'s mod runs the exact command once on the host, outside any sandbox, in cwd (bash -c), and the stdout, stderr and exit code arrive as a message; on rejection the rejection and its reason arrive. Leave the command to this mod and wait for that message.',
      'The mod runs bash -c with no TTY, so a command that needs a password, pinentry or other TTY input (sudo) goes to the user as a one-line shell code block they run with its run button instead. A denial, rejection or "stop"/"cancel" from the user still halts that line of work.',
      'Each approval runs the command once; running it again needs a new request.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The exact command to run, byte for byte, as bash -c will run it' },
        cwd: { type: 'string', description: 'Absolute directory to run it in (a Windows drive path like C:\\... is accepted)' },
        why_only_way: { type: 'string', description: 'Written in Korean (한국어), the user\'s language: why this command is the only correct way to do the work; for a heavy job, add its cost and the current load. Commands, paths and identifiers inside it stay as written' },
        alternatives: {
          type: 'array', minItems: 1,
          description: 'The other approaches considered and why each was rejected',
          items: {
            type: 'object',
            properties: { approach: { type: 'string' }, rejected_because: { type: 'string' } },
            required: ['approach', 'rejected_because'],
          },
        },
        blocks: { type: 'string', description: 'The work that waits on this command' },
      },
      required: ['command', 'cwd', 'why_only_way', 'alternatives', 'blocks'],
    },
  },
] satisfies ToolSpec[]

type Ctx = EngineInterface
type Outcome = Extract<ApprovalRequest, { status: 'executed' | 'rejected' }>

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err))
const log = ($: Ctx, text: string) => $.ui.log(`[request] ${text}`, { to: 'debug' })
const toolError = (text: string) => ({ result: text, isError: true as const, text })
const ok = (text: string) => ({ result: text, text })
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
// The user reads why_only_way in Korean; any Hangul syllable counts, so a
// reason mixing a command or identifier with Korean prose passes.
const isKorean = (v: string) => /[가-힣]/.test(v)
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const isUndelivered = (r: ApprovalRequest): r is Outcome =>
  (r.status === 'executed' || r.status === 'rejected') && !r.delivered

const requests = async ($: Ctx): Promise<ApprovalRequest[]> => (await $.state.get(REQUESTS)).value ?? []

const isAlternative = (a: unknown): a is Alternative =>
  typeof a === 'object' && a !== null && 'approach' in a && 'rejected_because' in a
  && nonEmpty(a.approach) && nonEmpty(a.rejected_because)

const isAlternatives = (v: unknown): v is Alternative[] => Array.isArray(v) && v.length >= 1 && v.every(isAlternative)

// Control characters (other than tab and newline), C1, line and paragraph
// separators, bidi controls and default-ignorables (zero-width, soft hyphen,
// variation selectors, tags, Hangul fillers) can make a terminal show
// something other than the bytes that run, as can a space lookalike, which
// draws as a space while bash keeps it inside the word.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u2800\u3000\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/u

// Prose the model wrote (why, alternatives, blocks) is drawn as text with any
// hidden character spelled out, so nothing it holds can restyle the row.
const HIDDEN_ALL = new RegExp(HIDDEN.source, 'gu')
const visible = (text: string) => text.replace(HIDDEN_ALL, c => `\\u{${c.codePointAt(0)?.toString(16)}}`)
// Model prose on one labelled line, so it cannot pass for a line of the command.
const oneLine = (text: string) => visible(text).replace(/\s+/g, ' ').trim()

// The engine draws the question as plain text (no Markdown), with a tab drawn
// as a space and hidden characters dropped or replaced, so such a command is
// shown as a JSON string with those characters as \uXXXX (one per UTF-16
// unit, so a tag character is its surrogate pair): exact, since JSON doubles
// every literal backslash.
const isEscaped = (command: string) => HIDDEN.test(command) || command.includes('\t')
const shownCommand = (r: ApprovalRequest) => (isEscaped(r.command)
  ? JSON.stringify(r.command).replace(HIDDEN_ALL, c => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''))
  : r.command)

// Each command line led by this gutter, so a line the command holds that looks
// like the review's prose still reads as part of the command. Four cells, as
// the indent it replaced, so dialogRows counts it the same.
const GUTTER = '  │ '

const asker = (r: ApprovalRequest) => `In ${oneLine(r.cwd)}, ${r.agentId ? `subagent ${oneLine(r.agentId)}` : 'the main session'} asks to run:`
const escapedNote = (r: ApprovalRequest) => (isEscaped(r.command) ? ['(it holds tabs, hidden or control characters; shown JSON-escaped)'] : [])
// The case for the command, one labelled row each: the same rows in the
// asked question and in the drawn review.
type CaseRow = { key: string; label: string; value: string }
const caseRows = (r: ApprovalRequest): CaseRow[] => [
  { key: 'why', label: 'Why', value: oneLine(r.why_only_way) },
  ...r.alternatives.map((a, i) => ({ key: `not-${i}`, label: 'Not', value: `${oneLine(a.approach)} — ${oneLine(a.rejected_because)}` })),
  { key: 'unblocks', label: 'Unblocks', value: oneLine(r.blocks) },
]

// The dialog's question: where it runs and who asked, the command behind a gutter,
// then the case for it, one labelled line each, and the question last. The
// command stays in it so the engine's own drawing (a refused tree) shows it.
export const reviewQuestion = (r: ApprovalRequest): string => [
  asker(r),
  ...escapedNote(r),
  ...shownCommand(r).split('\n').map(line => `${GUTTER}${line}`),
  '',
  ...caseRows(r).map(c => `${c.label}: ${c.value}`),
  'Run this command once?',
].join('\n')

// The question drawn under the whole review the tree draws above the dialog.
const shortQuestion = (r: ApprovalRequest): string => `Run ${r.id} once?`
// The question drawn under only the header and command, when the case does
// not fit the engine's rows around the dialog: the case moves into it.
const caseQuestion = (r: ApprovalRequest): string =>
  [...caseRows(r).map(c => `${c.label}: ${c.value}`), shortQuestion(r)].join('\n')

// The engine cuts a question longer than this many characters with "…".
// Approve needs the asked question under it, which also keeps the command
// drawn as Code under Code's 10000-character source cap.
const QUESTION_LIMIT = 2000

const cap = (text: string): string => {
  if (text.length <= OUTPUT_CAP) return text
  const half = OUTPUT_CAP / 2
  return `${text.slice(0, half)}\n[... ${text.length - OUTPUT_CAP} characters omitted by the request mod ...]\n${text.slice(-half)}`
}

// On Windows a bare `bash` is WSL's (WindowsApps\bash.exe, paths under /mnt/c); run Git Bash, found as Claude Code finds it for its
// Bash tool (strings of claude.exe 2.1.288): CLAUDE_CODE_GIT_BASH_PATH when a bash/sh that exists, then the two Program Files
// installs, then <dir of the first git.exe on PATH>\..\bin\bash.exe. The API exposes no platform; OS=Windows_NT marks Windows.
const GIT_BASH_NAMES = ['bash.exe', 'sh.exe', 'bash', 'sh']
const gitBashPath = async ($: Ctx): Promise<string> => {
  const set = await $.env.get('CLAUDE_CODE_GIT_BASH_PATH')
  if (set && GIT_BASH_NAMES.includes((set.split(/[\\/]/).pop() ?? '').toLowerCase()) && await $.fs.exists(set)) return set
  for (const p of ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe']) if (await $.fs.exists(p)) return p
  const path = (await $.env.get('Path')) ?? (await $.env.get('PATH')) ?? ''
  for (const dir of path.split(';').filter(Boolean)) {
    if (!await $.fs.exists(`${dir}\\git.exe`)) continue
    const bash = `${dir}\\..\\bin\\bash.exe`
    if (await $.fs.exists(bash)) return bash
  }
  throw new Error('Git Bash not found (a bare bash here would be WSL); set CLAUDE_CODE_GIT_BASH_PATH to your bash.exe location')
}
const shellFor = async ($: Ctx): Promise<string> => (await $.env.get('OS')) === 'Windows_NT' ? gitBashPath($) : 'bash'

// $.process.run resolves only once both pipes close, so a background child that inherited them (a daemon the command
// started) held the result until the timeout. The command, its own argument ($1, byte for byte), runs in a child bash
// with stdin from /dev/null and output to temp files, replayed onto the pipes once it exits; on Git Bash neither an
// MSYS nor a native (`cmd //c start /b`) background child keeps the pipe handles through that redirect.
export const RUN_WRAPPER = [
  'o=$(mktemp) && e=$(mktemp) || exit 125',
  '"$BASH" -c "$1" </dev/null >"$o" 2>"$e"; s=$?',
  'cat "$o"; cat "$e" >&2; rm -f "$o" "$e"; exit $s',
].join('\n')

const execute = async ($: Ctx, r: ApprovalRequest): Promise<ExecResult> => {
  const started = Date.now()
  try {
    const out = await $.process.run([await shellFor($), '-c', RUN_WRAPPER, 'request', r.command], { cwd: r.cwd, timeoutMs: TIMEOUT_MS })
    const cut = (s: string, isTruncated: boolean) => `${cap(s)}${isTruncated ? '\n[... output past 4 MiB dropped by the host ...]' : ''}`
    return {
      exitCode: out.exitCode,
      stdout: cut(out.stdout, out.isStdoutTruncated),
      stderr: cut(out.stderr, out.isStderrTruncated),
      durationMs: Date.now() - started,
    }
  } catch (err) {
    const durationMs = Date.now() - started
    // Claude Code's built-in sec-default (seated on Team profiles) refuses a mod's re-run of a Bash call the
    // classifier denied; no mod can run it, so the user runs it from their own prompt.
    if (/repeats a Bash call that is not allowed/.test(errText(err))) {
      return { exitCode: null, stdout: '', stderr: '', durationMs, failure: `not run: Claude Code's sec-default refuses a mod's re-run of a Bash call the auto-mode classifier denied (${errText(err)}). Hand the user the command as one one-line shell code block to run with its run button, and raise no further request for it.` }
    }
    const failure = durationMs >= TIMEOUT_MS - 1000
      ? `timed out after ${TIMEOUT_MS / 1000} s and was killed (${errText(err)})`
      : `could not run: ${errText(err)}`
    return { exitCode: null, stdout: '', stderr: '', failure, durationMs }
  }
}

const outcomeText = (r: Outcome): string => {
  const head = `Approval request ${r.id} (request mod) for: ${r.command}\n  cwd: ${r.cwd}`
  if (r.status === 'rejected') {
    return `${head}\nThe user REJECTED it${r.reason ? `: ${r.reason}` : ' (no reason given)'}. Nothing was run. Treat this as the user's denial: halt that line of work.`
  }
  const x = r.result
  return [
    `${head}\nThe user approved it and the request mod ran it once (${x.durationMs} ms). The approval is spent; running it again needs a new request.`,
    x.failure ? `Run failure: ${x.failure}` : `Exit code: ${x.exitCode}`,
    `stdout:\n${x.stdout || '(empty)'}`,
    `stderr:\n${x.stderr || '(empty)'}`,
    `Resume the blocked work: ${r.blocks}`,
  ].join('\n\n')
}

const toMain = async ($: Ctx, text: string, ids: string): Promise<boolean> => {
  const turnId = (await $.state.get(TURN)).value ?? null
  if (turnId) {
    try {
      const r = await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
      if (!r.deny) return true
      log($, `session.append denied for ${ids} during turn ${turnId}: ${r.deny}; falling back to prompt.submit`)
    } catch (err) {
      log($, `session.append failed for ${ids} during turn ${turnId}: ${errText(err)}; falling back to prompt.submit`)
    }
  }
  try {
    const r = await $.prompt.submit({ text })
    if (!('drop' in r && r.drop)) return true
    log($, `prompt.submit dropped ${ids}: ${r.drop}`)
  } catch (err) {
    log($, `prompt.submit failed for ${ids}: ${errText(err)}`)
  }
  return false
}

// A subagent's request goes back to that subagent (a finished one is resumed,
// as SendMessage does); if that fails, main gets it with the requester named.
const deliverOne = async ($: Ctx, r: Outcome): Promise<boolean> => {
  const text = outcomeText(r)
  if (!r.agentId) return toMain($, text, r.id)
  try {
    const sent = await $.session.send({ to: { agentId: r.agentId }, text })
    if (sent.isDelivered) return true
    log($, `session.send to ${r.agentId} for ${r.id} not delivered: ${sent.reason}; delivering to main`)
  } catch (err) {
    log($, `session.send to ${r.agentId} for ${r.id} failed: ${errText(err)}; delivering to main`)
  }
  return toMain($, `${text}\n\nThis outcome is for subagent ${r.agentId}, which raised ${r.id}; the request mod could not reach it. Relay this message to it with SendMessage.`, r.id)
}

const deliveryPass = async ($: Ctx) => {
  for (const r of (await requests($)).filter(isUndelivered)) {
    if (!(await deliverOne($, r))) continue
    await update($, REQUESTS, rs => (rs ?? []).map(x => (x.id === r.id && isUndelivered(x) ? { ...x, delivered: true } : x)))
  }
}

// Passes run one at a time: two overlapping passes (a walk and a session
// start's settling) would both read an outcome as undelivered and send it twice.
let deliveries: Promise<void> = Promise.resolve()
const deliverUndelivered = ($: Ctx): Promise<void> => {
  const pass = deliveries.then(() => deliveryPass($))
  deliveries = pass.catch(() => undefined)
  return pass
}

const INTERRUPTED = 'interrupted (session ended or mod reloaded) while running; it may or may not have completed'

// runIds this module instance is executing right now. A reload starts it empty,
// so a session.start mid-run (a /clear) leaves a live run alone while an orphan
// from a reload or exit is still settled.
const liveRuns = new Set<string>()
const withoutRun = ({ runId: _, ...rest }: ApprovalRequest & { runId?: string }) => rest
const isOrphan = (r: ApprovalRequest) => r.status === 'running' && !liveRuns.has(r.runId)

// A run cut off by a reload or exit is settled as interrupted, never re-run.
const settleInterrupted = async ($: Ctx) => {
  const rs = await requests($)
  if (!rs.some(isOrphan)) return
  await update($, REQUESTS, list => (list ?? []).map((x): ApprovalRequest => (isOrphan(x)
    ? { ...withoutRun(x), status: 'executed', delivered: false, result: { exitCode: null, stdout: '', stderr: '', failure: INTERRUPTED, durationMs: 0 } }
    : x)))
  await deliverUndelivered($)
}

// Single use: only the walk whose runId lands on the pending request runs it.
const claim = async ($: Ctx, id: string): Promise<ApprovalRequest | undefined> => {
  const runId = `${id}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const written = await update($, REQUESTS, rs => (rs ?? []).map((x): ApprovalRequest => (x.id === id && x.status === 'pending' ? { ...x, status: 'running', runId } : x)))
  const claimed = written.find(x => x.id === id && x.status === 'running' && x.runId === runId)
  if (claimed) liveRuns.add(runId)
  return claimed
}

// Runs an approved request once: the claim makes it single-use, so a second
// approval of the same id (two dialogs on it) runs nothing.
const approveAndRun = async ($: Ctx, id: string) => {
  const run = await claim($, id)
  if (!run) return
  const runId = run.status === 'running' ? run.runId : ''
  try {
    $.ui.toast(`${run.id} running: ${run.command}`)
    const result = await execute($, run)
    // Only the run that claimed it completes it; a settled entry keeps its report, sent once.
    const written = await update($, REQUESTS, rs => (rs ?? []).map((x): ApprovalRequest => (x.id === run.id && x.status === 'running' && x.runId === runId
      ? { ...x, status: 'executed', result, delivered: false } : x)))
    if (!written.some(x => x.id === run.id && x.status === 'executed' && x.runId === runId)) {
      log($, `${run.id} finished after it was settled as interrupted (exit ${result.exitCode ?? result.failure}); its result was not delivered`)
    }
  } finally {
    liveRuns.delete(runId)
  }
}

// `delivered`: the caller hands the rejection over itself (the raise's own result).
const reject = async ($: Ctx, id: string, reason: string | undefined, delivered = false) => {
  const written = await update($, REQUESTS, rs => (rs ?? []).map((x): ApprovalRequest => (x.id === id && x.status === 'pending'
    ? { ...x, status: 'rejected', delivered, ...(reason ? { reason } : {}) } : x)))
  return written.find((x): x is Outcome => x.id === id && x.status === 'rejected')
}

// The dialog's options, Approve first as the primary choice (the user's call);
// Esc is the way to keep a request pending. Text typed under the dialog's
// Other denies with that text as the reason.
const DENY = 'Deny'
const APPROVE = 'Approve and run'

// Terminal cells a string takes: wide (CJK, emoji) counts 2 and a tab 8, so
// the estimate errs tall, which only ever withholds Approve.
const cells = (text: string) => {
  let n = 0
  for (const ch of text) n += ch === '\t' ? 8 : (ch.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1
  return n
}
const clip = (text: string, room: number) => {
  if (room <= 1) return ''
  if (cells(text) <= room) return text
  let out = ''
  for (const ch of text) {
    if (cells(out + ch) > room - 1) break
    out += ch
  }
  return `${out}…`
}

// One band row: "● 2 approval requests  R3 git push …  [ Review ]", the
// preview cut to what is left of bodyColumns after the fixed parts.
export const bandPreview = (first: ApprovalRequest, room: number): string =>
  clip(`${first.id} ${visible(first.command.replace(/\s*\n\s*/g, ' ⏎ '))}`, room)

// Rows the dialog needs to show the whole question: each line wrapped at the
// width less the dialog's padding and the multi-line gutter, plus the
// dialog's own rows (border, chip, the three options and Other, the hints
// line) with slack for the surface's chrome. A guess at the engine's layout,
// made tall: the engine wraps the question (bold Text, no truncation).
const DIALOG_CHROME_ROWS = 10
// Rows a text takes as Text wraps it (word wrap keeping every space, a word
// wider than the row broken across rows): a space that falls on a full row
// starts the next one, and a wide character that would straddle a broken
// row's last column moves whole to the next. Wide characters and tabs count
// as cells counts them, so it errs tall.
const wrappedRows = (line: string, width: number) => {
  let rows = 1
  let col = 0
  line.split(' ').forEach((word, i) => {
    if (i > 0) {
      if (col >= width) { rows += 1; col = 0 }
      col += 1
    }
    const w = cells(word)
    if (col + w <= width) { col += w; return }
    if (col > 0) { rows += 1; col = 0 }
    if (w <= width) { col = w; return }
    for (const ch of word) {
      const c = cells(ch)
      if (col > 0 && col + c > width) { rows += 1; col = 0 }
      col += c
    }
  })
  return rows
}
const rowsAt = (text: string, width: number) =>
  text.split('\n').reduce((n, line) => n + wrappedRows(line, Math.max(1, width)), 0)
export const dialogRows = (question: string, columns: number): number => rowsAt(question, columns - 6) + DIALOG_CHROME_ROWS

// The engine refuses a tree that draws more than 12 rows around the dialog,
// by its own static count, mirrored here (claude 2.1.288): a block Text is
// one row plus a row per newline and per 40 cells of each text child; a Code
// is its lines plus a row per 40 cells of its source.
const AROUND_DIALOG_ROWS = 12
const ROW_CELLS = 40
const textCost = (texts: readonly string[]) =>
  1 + texts.reduce((n, t) => n + (t.split('\n').length - 1) + Math.floor(cells(t) / ROW_CELLS), 0)
const codeCost = (source: string) => source.split('\n').length + Math.floor(cells(source) / ROW_CELLS)
// The frame drawn around the command: the engine counts a Box's borderStyle
// as 2 rows (claude 2.1.288), its top and bottom edges.
const FRAME_ROWS = 2

// What the tree draws above the dialog, and the question under it: the whole
// review when the engine's count allows it, else the header and command with
// the case left in the question, else nothing (the engine's plain dialog).
type Layout = { hasCase: boolean; question: string }
const layoutOf = (r: ApprovalRequest): Layout | undefined => {
  const head = textCost([asker(r)]) + escapedNote(r).reduce((n, note) => n + textCost([note]), 0) + FRAME_ROWS + codeCost(shownCommand(r))
  const whole = head + caseRows(r).reduce((n, c) => n + textCost([`${c.label}:`, ` ${c.value}`]), 0)
  if (whole <= AROUND_DIALOG_ROWS) return { hasCase: true, question: shortQuestion(r) }
  if (head <= AROUND_DIALOG_ROWS) return { hasCase: false, question: caseQuestion(r) }
  return undefined
}


// The review dialogs open now, by request id (the dialog's chip). The hooks
// below know one by its chip, question and labels: the tool.call hook adds
// the descriptions and watches for an idle auto-answer, the render hook
// records whether the last drawing could show the whole question; an Approve
// answer counts only when both happened. A module value: a reload forgets
// it, and an answer to a forgotten dialog leaves the request pending.
type OpenDialog = { id: string; question: string; position: string; isApprovable: boolean; isDrawn?: true; isWatched?: true; idleMs?: number }
const openDialogs = new Map<string, OpenDialog>()

type Decision = { kind: 'approve' } | { kind: 'deny'; reason?: string } | { kind: 'none'; why: string }

// One review dialog: the engine's AskUserQuestion through $.ui.ask (a plugin's
// own $.tool.call of it is refused by the host). $.ui.ask takes labels only;
// the tool.call hook below fills in descriptions. The caller's hook awaits
// it: a $.ui.ask made after that hook returned skips this mod's own hooks
// (seen in the plugin test kit), and with them the idle watch.
const askOne = async ($: Ctx, r: ApprovalRequest, position: string): Promise<Decision> => {
  const question = reviewQuestion(r)
  const open: OpenDialog = { id: r.id, question, position, isApprovable: false }
  openDialogs.set(r.id, open)
  try {
    const answer = await $.ui.ask(question, { options: [APPROVE, DENY], header: r.id })
      .catch((err: unknown) => { throw new Error(`dismissed: ${errText(err)}`) })
    if (open.idleMs !== undefined) return { kind: 'none', why: `auto-answered after ${open.idleMs} ms idle` }
    if (answer.trim() === '') return { kind: 'none', why: 'kept for later' }
    if (answer === APPROVE) {
      if (!open.isWatched) return { kind: 'none', why: 'Approve was answered on a dialog this mod did not see asked' }
      // A dialog this mod's render hook never drew was drawn by a front end outside the terminal tree (T3 Code over
      // the Agent SDK); it shows the question unmeasured, so only the engine's length cap can be checked.
      const isExternal = !open.isDrawn && question.length <= QUESTION_LIMIT
      if (!open.isApprovable && !isExternal) return { kind: 'none', why: 'Approve was answered but the last drawing could not show the whole command' }
      return { kind: 'approve' }
    }
    return { kind: 'deny', ...(answer === DENY ? {} : { reason: answer.trim() }) }
  } finally {
    if (openDialogs.get(r.id) === open) openDialogs.delete(r.id)
  }
}

// The open review an AskUserQuestion carries, if it is one of ours: one
// single-select question with an open request's chip, the question asked
// for it, and our labels. It hands back that question, typed as checked here.
type DialogQuestion = { header: string; question: string; options: { label: string; description?: string }[] }
const ourDialog = (questions: readonly unknown[]): { open: OpenDialog; q: DialogQuestion } | undefined => {
  if (questions.length !== 1) return undefined
  const q = questions[0]
  if (typeof q !== 'object' || q === null) return undefined
  const { header, question, options } = q as { header?: unknown; question?: unknown; options?: unknown }
  if (typeof header !== 'string' || !Array.isArray(options)) return undefined
  const open = openDialogs.get(header)
  if (!open || question !== open.question) return undefined
  const labels = options.map((o: unknown) => (typeof o === 'object' && o !== null && 'label' in o ? o.label : undefined))
  if (labels.length !== 2 || labels[0] !== APPROVE || labels[1] !== DENY) return undefined
  return { open, q: q as DialogQuestion }
}

// The review of `ids`, one dialog per request in order, from the calling hook,
// which awaits it. A dialog left undecided (Esc, idle) ends the walk
// and what is left waits in the band. An approved command runs on after the
// walk and its outcome arrives as a message, as does a rejection, except the
// one for `inBand`, which the walk returns for the raise to answer with: a
// message submitted from inside that tool call would wait for the turn.
type InBand = { kind: 'approved' } | { kind: 'rejected'; outcome: Outcome } | undefined
const walkDialogs = async ($: Ctx, ids: readonly string[], inBand?: string): Promise<InBand> => {
  let answered: InBand
  try {
    for (const id of ids) {
      const all = await requests($)
      const q = all.find(x => x.id === id)
      if (!q || q.status !== 'pending' || openDialogs.has(id)) continue
      const rest = all.filter(x => x.status === 'pending' && x.id !== id).length
      const decision = await askOne($, q, rest ? ` with ${plural(rest, 'other')}` : '').catch((err: unknown): Decision => ({ kind: 'none', why: errText(err) }))
      if (decision.kind === 'none') {
        log($, `${q.id} left pending: ${decision.why}`)
        break
      }
      if (decision.kind === 'approve') {
        if (q.id === inBand) answered = { kind: 'approved' }
        void approveAndRun($, q.id).then(() => deliverUndelivered($))
          .catch((err: unknown) => log($, `${q.id} run failed: ${errText(err)}`))
      } else {
        const rejected = await reject($, q.id, decision.reason, q.id === inBand)
        if (q.id === inBand && rejected) answered = { kind: 'rejected', outcome: rejected }
        else void deliverUndelivered($).catch((err: unknown) => log($, `delivery failed: ${errText(err)}`))
      }
    }
  } catch (err) {
    log($, `review failed: ${errText(err)}`)
  } finally {
    log($, 'review ended')
  }
  return answered
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    for (const t of TOOLS) {
      try {
        await $.tool.register(t)
      } catch (err) {
        log($, `tool.register(${t.name}) failed: ${errText(err)}`)
      }
    }
    try {
      await $.command.register({ name: 'approvals', description: 'Review the Bash commands the model escalated, one dialog each' })
    } catch (err) {
      log($, `command.register(approvals) failed: ${errText(err)}`)
    }
    // Delivery may submit a prompt, so the session's start never waits on it.
    void settleInterrupted($).catch((err: unknown) => log($, `settling interrupted runs failed: ${errText(err)}`))
    // The band replaced the status line entry; clear one an older version left.
    $.ui.status(undefined)
    return started
  })

  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    // turn.start also fires for subagent turns; only the main loop owns TURN.
    if (!e.agentId) await $.state.set(TURN, r.turnId)
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) await $.state.set(TURN, null)
    return r
  })

  // The classifier's deny goes to the user as Claude Code's own permission dialog: their approval there is a real
  // allow, which sec-default honours, where the request dialog's approval of a denied call is refused at process.run.
  // A failed hook is skipped and the classifier's verdict stands.
  on('tool.judge', async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision !== 'deny') return verdict
    log($, `classifier denied ${e.tool} (${verdict.reason ?? 'no reason'}); asking the user`)
    return { decision: 'ask', reason: `Auto mode's classifier denied this${verdict.reason ? `: ${verdict.reason}` : ''}. Approve to run it anyway.` }
  })

  on('tool.call', { tool: RAISE_TOOL }, async ($, e) => {
    const { command, cwd, why_only_way, alternatives, blocks } = e
    if (!nonEmpty(command)) return toolError('Call raise_approval_request with command as the exact Bash command to run.')
    if (typeof cwd !== 'string' || !(cwd.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cwd)) || /[\n\r]/.test(cwd) || HIDDEN.test(cwd)) {
      return toolError('cwd must be an absolute directory path (a Windows drive path like C:\\... is accepted) with no control, bidi or zero-width characters.')
    }
    if (!nonEmpty(why_only_way)) return toolError('why_only_way must say why this command is the only correct way.')
    if (!isKorean(why_only_way)) return toolError('Rewrite why_only_way in Korean (한국어), keeping commands and identifiers as written, and raise the request again.')
    if (!isAlternatives(alternatives)) return toolError('alternatives must be one or more {approach, rejected_because} objects with non-empty strings.')
    if (!nonEmpty(blocks)) return toolError('blocks must name the work that waits on this command.')
    const base = {
      command, cwd, why_only_way, blocks,
      alternatives: alternatives.map(a => ({ approach: a.approach, rejected_because: a.rejected_because })),
      ...(e.agentId ? { agentId: e.agentId } : {}),
    }
    const written = await update($, REQUESTS, rs => {
      const list = rs ?? []
      const n = list.reduce((max, r) => Math.max(max, Number(r.id.slice(1)) || 0), 0) + 1
      return [...list, { ...base, id: `R${n}`, status: 'pending' as const }]
    }).catch((err: unknown) => new Error(errText(err)))
    if (written instanceof Error) {
      log($, `raise: state write failed for "${command}": ${written.message}`)
      return toolError(`raise_approval_request failed to queue: ${written.message}`)
    }
    // The change appends last, so the written list ends with this request.
    const id = written.at(-1)?.id ?? '(unknown)'
    // The review opens now and this call waits on it, as AskUserQuestion does.
    const answered = await walkDialogs($, [id], id)
    if (answered?.kind === 'rejected') return ok(outcomeText(answered.outcome))
    if (!answered) {
      return ok(`${id} is waiting for the user's review: they closed the dialog, and it stays in the approval band (or /approvals). The outcome arrives as a message; until then continue with work that does not depend on it (${blocks}).`)
    }
    return ok(`${id} was approved by the user and runs once now. Its stdout, stderr and exit code arrive as a message; wait for it before work that depends on it (${blocks}).`)
  })

  on('command.run', { command: 'approvals' }, async $ => {
    // The engine prefixes the plugin's name to this text, so it carries none of its own.
    if (openDialogs.size) return { text: 'the review dialog is already open.' }
    const pending = (await requests($)).filter(r => r.status === 'pending')
    if (!pending.length) {
      void deliverUndelivered($).catch((err: unknown) => log($, `redelivery failed: ${errText(err)}`))
      return { text: 'no pending approval requests.' }
    }
    await walkDialogs($, pending.map(r => r.id))
    return { text: `reviewed ${plural(pending.length, 'pending approval request')}; Esc left the rest in the band.` }
  })

  // Our review dialog on its way to the engine: $.ui.ask passes labels only,
  // so the options get their descriptions here, in the asked input. Every
  // other AskUserQuestion passes untouched. On the way back, an idle
  // auto-answer (afkTimeoutMs) is marked so it decides nothing.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const open = ourDialog(e.questions)?.open
    if (!open) return next(e)
    const r = (await requests($)).find(x => x.id === open.id && x.status === 'pending')
    if (!r) return next(e)
    const described: Record<string, string> = {
      [APPROVE]: 'Run the command shown once with bash -c, byte for byte (the frame around it, or the "│" gutter before its lines, is the dialog\'s, not the command\'s)',
      [DENY]: `Tell the model no; type under Other to give the reason. Esc keeps it pending in the band${open.position}`,
    }
    const q = e.questions[0]
    if (!q) return next(e)
    const options = q.options.map(o => ({ ...o, description: described[o.label] ?? '' }))
    open.isWatched = true
    const out = await next({ ...e, questions: [{ ...q, options }] })
    if ('result' in out && out.result && typeof out.result === 'object') {
      const idle = (out.result as { afkTimeoutMs?: unknown }).afkTimeoutMs
      if (typeof idle === 'number') open.idleMs = idle
    }
    return out
  })

  // Our review dialog as drawn: Approve counts only while the whole question,
  // command included, is drawn uncut: under the engine's length cap and
  // within the surface's rows. A rewrite may change descriptions but not the
  // options, so otherwise Approve stays listed and its description says it
  // will not run and why. When it fits, the review is drawn above the dialog
  // (the command highlighted, the case as labelled rows) and the dialog asks
  // only the one-line question (see layoutOf for a review over the engine's
  // rows around the dialog).
  on('ui.render', { component: 'AskUserQuestion' }, async ($, e, next) => {
    const ours = ourDialog(e.props.questions)
    if (!ours) return next(e)
    const { open, q } = ours
    open.isDrawn = true
    const r = (await requests($)).find(x => x.id === open.id && x.status === 'pending')
    const layout = r ? layoutOf(r) : undefined
    const tooLong = open.question.length > QUESTION_LIMIT
    // The plain question plus the frame's edges is always the tallest layout:
    // every tree draws a subset of its lines, the command framed rather than
    // behind the gutter, over a shorter question.
    const needs = r && e.viewport ? dialogRows(open.question, e.viewport.columns) + (layout ? FRAME_ROWS : 0) : undefined
    const fits = !tooLong && needs !== undefined && e.viewport !== undefined && needs <= e.viewport.rows
    open.isApprovable = fits
    if (fits && r && layout) {
      const { Box, Code, Text } = $.ui.resolve(e)
      const dialog = await next({ ...e, props: { ...e.props, questions: [{ ...q, question: layout.question }] } })
      return (
        <Box flexDirection="column">
          <Text key="request-asker" bold>{asker(r)}</Text>
          {escapedNote(r).map(note => <Text key="request-escaped">{note}</Text>)}
          <Box key="request-frame" borderStyle="round" borderColor="yellow" paddingX={1}>
            <Code key="request-command" language="bash" source={shownCommand(r)} wrap="wrap" />
          </Box>
          {(layout.hasCase ? caseRows(r) : []).map(c => (
            <Text key={`request-${c.key}`} wrap="wrap"><Text bold>{`${c.label}:`}</Text>{` ${c.value}`}</Text>
          ))}
          {dialog}
        </Box>
      )
    }
    if (fits) return next(e)
    const why = !r ? 'it is no longer pending'
      : tooLong ? `the review is ${open.question.length} characters and the dialog cuts it at ${QUESTION_LIMIT}; run it yourself or ask for a shorter command`
        : !e.viewport || needs === undefined ? 'this surface did not report its size'
          : `it needs ${needs} rows and the window has ${e.viewport.rows}; enlarge it, then Review from the band`
    const options = q.options.map(o => (o.label === APPROVE ? { ...o, description: `Unavailable, runs nothing: ${why}` } : o))
    return next({ ...e, props: { ...e.props, questions: [{ ...q, options }] } })
  })

  // Review opens the dialogs from this press hook, which awaits them, rather
  // than from the Button's closure, whose $ outlives its drawing's hook (see
  // askOne).
  on('ui.press', { plugin: 'request', element: 'review' }, async ($, e, next) => {
    const pending = (await requests($)).filter(r => r.status === 'pending')
    if (!openDialogs.size) await walkDialogs($, pending.map(r => r.id))
    return next(e)
  })

  // The band: one row while anything waits on the user, composed above what
  // the plugins beneath draw (ask-later's row) rather than hiding it. Review
  // reopens the dialogs.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const all = await requests($)
    const pending = all.filter(r => r.status === 'pending')
    const undelivered = all.filter(isUndelivered).length
    if (!pending.length && !undelivered) return next(e)
    const below = await next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const first = pending[0]
    const row = first
      ? (() => {
        const head = `● ${plural(pending.length, 'approval request')}  `
        // "[ Review ]" plus the gaps around the preview.
        const room = e.props.bodyColumns - cells(head) - ('Review'.length + 4) - 2
        return (
          <Box key="request-band" flexDirection="row">
            <Text color="yellow" bold>{head}</Text>
            <Text dimColor wrap="truncate-end">{bandPreview(first, room)}</Text>
            <Text>  </Text>
            <Button key="review" label="Review" hotkey="r" variant="primary" onPress={() => {}} />
          </Box>
        )
      })()
      : (
        <Box key="request-band" flexDirection="row">
          <Text color="yellow" bold>{`● ${plural(undelivered, 'result')} undelivered  `}</Text>
          <Button key="redeliver" label="Redeliver" onPress={() => void deliverUndelivered($).catch((err: unknown) => log($, `redelivery failed: ${errText(err)}`))} />
        </Box>
      )
    return (
      <Box flexDirection="column">
        {row}
        {below}
      </Box>
    )
  })
}
