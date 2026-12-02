import type { ApiMessage, EngineInterface, Register, SessionMessage, Timer, TimerCall, TurnStepChunk, TurnStepResult, TurnUsage } from 'claude-code'

// hetero-subagents: pinned Codex and Antigravity agent types.
//
// The Agent tool spawns `hetero-subagents:codex:gpt-6-luna` like any agent, so
// the engine owns the agentId, the background task, the completion
// notification and SendMessage resumes. This plugin answers every `turn.step`
// of those agents without `next`, so no Claude request is ever sent.
//
// Codex keeps its own shell and apply_patch, sandboxed by the agent type. The
// Claude-side tools codex lacks (read-only MCP tools, Skill, WebFetch, WebSearch)
// are handed to codex as dynamic tools. When codex calls one, the step answers
// with that tool_use and stops with `tool_use`, so Claude Code runs the tool
// inside this agent's loop (hooks, permissions, MCP auth all apply); the next
// step reads the tool_result and hands it back to the codex call that is still
// waiting. Codex's developer instructions are built by developerInstructions:
// the environment and skill listing from the agent's first message, the
// implementer role, the owner's agent and style rules, and the target repo's own rules.
//
// A hooks module has no Node and no sockets, so each backend has a Node bridge
// speaking HTTP on a unix socket to the mod and JSON-RPC on stdio to its CLI.

export const TYPES = {
  'codex:gpt-6.1-sol': { backend: 'codex', model: 'gpt-6.1-sol', effort: 'medium', sandbox: 'workspace-write', blurb: 'default implementer for multi-file code changes from a settled plan; its report lists every blocker and skipped step' },
  'codex:gpt-6-luna': { backend: 'codex', model: 'gpt-6-luna', effort: 'xhigh', sandbox: 'workspace-write', blurb: 'cheapest implementer, for mechanical bulk edits whose Done-when command the caller reruns; no web or MCP lookups' },
  'codex:gpt-6.2-astra': { backend: 'codex', model: 'gpt-6.2-astra', effort: 'high', sandbox: 'read-only', blurb: 'read-only cross-vendor reviewer for a high-stakes diff a Claude worker wrote; each finding carries file:line and the quoted line' },
  'agy:gemini-4-neon-high': { backend: 'acp', model: 'gemini-4-neon-high', effort: 'high', sandbox: 'read-only', blurb: 'read-only long-context reader (256k+ tokens of input) and second security reviewer; each finding carries file:line and the quoted line, which the caller checks' },
  'codex:gpt-5.6-sol': { backend: 'codex', model: 'gpt-5.6-sol', effort: 'medium', sandbox: 'read-only', blurb: 'read-only writer for a Korean PR body from given facts (short problem, two-line solution); the caller fact-checks every claim against the repo' },
  'agy:gemini-4-argon-high': { backend: 'acp', model: 'gemini-4-argon-high', effort: 'high', sandbox: 'read-only', blurb: 'read-only writer for a short team announcement such as a Slack post (one claim per top-level bullet, numbers nested under it); the caller fixes its tone and fact-checks every claim' },
} as const
type TypeName = keyof typeof TYPES
type Backend = typeof TYPES[TypeName]['backend']
const PREFIX = 'hetero-subagents:'
const MODEL_AUTO_COMPACT_TOKEN_LIMIT = 150000

// Claude-side tools codex has no equivalent of. Read/Edit/Write/Bash/Grep/Glob
// stay codex's own (shell + apply_patch). Agent is left out: a codex agent
// spawning agents would nest a second agent loop under a step this plugin holds.
type JsonSchema = Record<string, unknown>
const str = (description: string) => ({ type: 'string', description })
export const BUILTIN_RELAY: Record<string, JsonSchema> = {
  Skill: { type: 'object', properties: { skill: str('A skill name from the available-skills list'), args: str('Optional arguments for the skill') }, required: ['skill'] },
  WebFetch: { type: 'object', properties: { url: str('The URL to fetch'), prompt: str('What to extract from the fetched content') }, required: ['url', 'prompt'] },
  WebSearch: {
    type: 'object',
    properties: { query: str('The search query'), allowed_domains: { type: 'array', items: { type: 'string' } }, blocked_domains: { type: 'array', items: { type: 'string' } } },
    required: ['query'],
  },
}
// $.tool.list() carries no input schema, so an MCP tool leaves the mod as an
// open object; the bridge swaps in the schema it harvests (see the bridge),
// and Claude Code's own validator answers a malformed call either way.
const OPEN_OBJECT: JsonSchema = { type: 'object', additionalProperties: true }

// Codex reserves the `mcp__` prefix for its own MCP tools ("dynamic tool name
// is reserved") and the Responses API caps a function name at 64 characters
// of [A-Za-z0-9_-], so an MCP tool goes to codex as `claude_mcp__…`, hashed
// when that would run long. Built-in names pass through unchanged.
export function codexName(claudeName: string): string {
  if (!claudeName.startsWith('mcp__')) return claudeName
  const name = `claude_${claudeName}`.replace(/[^A-Za-z0-9_-]/g, '_')
  if (name.length <= 64) return name
  let h = 0x811c9dc5
  for (let i = 0; i < claudeName.length; i++) h = Math.imul(h ^ claudeName.charCodeAt(i), 0x01000193) >>> 0
  return `${name.slice(0, 55)}_${h.toString(16).padStart(8, '0')}`
}

export type DynamicTool = { type: 'function'; name: string; description: string; inputSchema: JsonSchema }
// `mcp` maps each MCP tool's codex name to its Claude name, the key the bridge's harvested schemas use.
export type Relay = { tools: DynamicTool[]; claudeName: Map<string, string>; mcp: Record<string, string> }
// Mutating MCP tools relayed despite the read-only filter, by exact name.
// raise_approval_request only queues a command for the user's /approvals review: a codex worker's
// sandbox-blocked command reaches the user instead of dead-ending, and nothing runs without approval.
export const RELAY_ALLOW = new Set(['mcp__request__raise_approval_request'])
export function relaySet(tools: readonly { name: string; description: string; mcp: boolean }[]): Relay {
  const claudeName = new Map<string, string>()
  const mcp: Record<string, string> = {}
  const out: DynamicTool[] = []
  const readOnly = /^(?:[a-z0-9]+_)*?(get|list|read|search|fetch|query|lookup|find|preview|whoami|guide)(?:_|$|[A-Z])/i
  for (const t of tools) {
    if (!t.mcp && !(t.name in BUILTIN_RELAY)) continue
    const toolName = t.name.slice(t.name.lastIndexOf('__') + 2)
    if (t.mcp && (!t.name.startsWith('mcp__') || !(readOnly.test(toolName) || RELAY_ALLOW.has(t.name)))) continue
    const name = codexName(t.name)
    claudeName.set(name, t.name)
    if (t.mcp) mcp[name] = t.name
    const description = name === t.name ? t.description || t.name : `Claude Code tool ${t.name}. ${t.description}`.trim()
    out.push({ type: 'function', name, description, inputSchema: BUILTIN_RELAY[t.name] ?? OPEN_OBJECT })
  }
  return { tools: out, claudeName, mcp }
}

export function typeOf(subagentType: string): TypeName | undefined {
  if (!subagentType.startsWith(PREFIX)) return undefined
  const t = subagentType.slice(PREFIX.length)
  return t in TYPES ? (t as TypeName) : undefined
}

// A step naming one of these models is a codex agent's, whatever this module
// knows of its id: Anthropic answers every one of them 404 model_not_found.
export function typeForModel(model: string): TypeName | undefined {
  return (Object.keys(TYPES) as TypeName[]).find(t => TYPES[t].model === model)
}

// A Claude model as the engine names one: an id, a provider-prefixed id, or an alias.
const CLAUDE_MODEL = /claude|anthropic|^(?:opus|sonnet|haiku|fable|opusplan|best|default)(?:\[|-|$)/i

// Whether a step belongs to codex, and which type serves it. The agent's type
// decides first: a model may be a stale definition's (`gpt-5.6-luna` from
// before a reload) or an Agent-tool override (`opus`), and either must still
// stay off Claude. Any non-Claude model also counts, since Anthropic would 404 it.
export type Claim = { ours: boolean; type?: TypeName }
export function codexClaim(model: string, subagentType?: string): Claim {
  if (subagentType?.startsWith(PREFIX)) return { ours: true, type: typeOf(subagentType) ?? typeForModel(model) }
  const type = typeForModel(model)
  if (type) return { ours: true, type }
  return { ours: model !== '' && !CLAUDE_MODEL.test(model) }
}

// The thread cwd is codex's workspace-write root. $.session.cwd() follows a
// shell `cd` in the main session, so a worker spawned from a subdirectory
// could write only there; the repo root keeps the whole project writable.
// Outside a repo (or with no git) the spawn directory itself stays the root.
export async function workspaceRoot(run: EngineInterface['process']['run'], cwd: string): Promise<string> {
  try {
    const r = await run(['git', 'rev-parse', '--show-toplevel'], { cwd })
    const top = r.stdout.trim()
    return r.exitCode === 0 && top ? top : cwd
  } catch {
    return cwd
  }
}

const stripReminders = (s: string) => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()

// The text this step must hand codex: the newest user row that is a real
// message (the spawn prompt on the first step, a SendMessage on a resume).
// A tool-result row can also carry a new user message, so its text is real
// prompt input and must not be discarded.
export function pendingPrompt(rows: readonly SessionMessage[]): string | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    if (!r) continue
    if (r.role === 'assistant') return undefined
    const text = stripReminders(r.text)
    if (text) return text
  }
  return undefined
}

type ContentItem = { type: 'inputText'; text: string } | { type: 'inputImage'; imageUrl: string }

function toItems(content: unknown): ContentItem[] {
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
  const items: ContentItem[] = []
  for (const b of blocks as { type: string; text?: string; source?: { type: string; media_type?: string; data?: string; url?: string } }[]) {
    if (b.type === 'text' && b.text) {
      const text = stripReminders(b.text)
      if (text) items.push({ type: 'inputText', text })
    } else if (b.type === 'image' && b.source) {
      const url = b.source.type === 'base64' ? `data:${b.source.media_type};base64,${b.source.data}` : b.source.url
      if (url) items.push({ type: 'inputImage', imageUrl: url })
    }
  }
  return items
}

// The answer to a relayed call: its tool_result, plus the text blocks Claude
// Code puts after it in the same message (a Skill's body arrives that way).
// A message delivered to the agent while the call ran (`delivered`, the texts
// session.receive queued) rides in that same message but is not the tool's:
// it comes back apart as `messages`, for codex to read as user input.
export function toolResultFor(api: readonly ApiMessage[], toolUseId: string, delivered: readonly string[] = []): { contentItems: ContentItem[]; success: boolean; messages?: string[] } | undefined {
  const last = api[api.length - 1]
  if (!last || last.role !== 'user') return undefined
  const blocks = last.content as ApiBlock[]
  const i = blocks.findIndex(b => b.type === 'tool_result' && b.tool_use_id === toolUseId)
  if (i < 0) return undefined
  const r = blocks[i]
  if (!r) return undefined
  const trailing = blocks.slice(i + 1).filter(b => b.type === 'text' || b.type === 'image')
  const isDelivered = (b: ApiBlock) => b.type === 'text' && typeof b.text === 'string' && delivered.some(d => d !== '' && stripReminders(b.text!).includes(d))
  const messages = trailing.filter(isDelivered).map(b => stripReminders(b.text!))
  const contentItems = r.toolDenialKind === 'user-rejected'
    ? [{ type: 'inputText' as const, text: 'user rejected this tool call' }]
    : [...toItems(r.content), ...toItems(trailing.filter(b => !isDelivered(b)))]
  return { contentItems: contentItems.length ? contentItems : [{ type: 'inputText', text: '(empty result)' }], success: !r.is_error, ...(messages.length ? { messages } : {}) }
}

// What the agent's first message carries ahead of the task itself: hook
// context, the deferred-tool list, environment, skill listing, CLAUDE.md,
// date. The last text block is the spawn prompt, which goes in as the turn.
export function inheritedContext(api: readonly ApiMessage[]): string {
  const first = api[0]
  if (!first || first.role !== 'user') return ''
  const texts = (first.content as { type: string; text?: string }[]).filter(b => b.type === 'text' && b.text).map(b => b.text!)
  return texts.slice(0, -1).join('\n\n')
}

const codexPreamble = (readOnly: boolean): string => `You are running as a subagent inside a Claude Code session; a Claude model delegated this task to you and reads your final message as the result.
${readOnly ? '- Read files and run read-only commands with your own shell; this sandbox rejects edits, so put any proposed change in your final message.' : '- Do file reads, edits and commands with your own shell and apply_patch tools.'}
- The Claude session's other tools are relayed to you as dynamic tools: read-only mcp__<server>__<tool> as claude_mcp__<server>__<tool>, Skill (load a skill from the listing below by name, then follow what it returns), WebFetch and WebSearch. Call them through tools.<name> in exec. Claude Code runs them with its own permissions and returns the result.
- Never call spawn_agent, followup_task, send_message, wait_agent, interrupt_agent or list_agents: this task runs in one agent, you.
- Where the instructions below name Claude tools you do not have (Read, Edit, Write, Bash, Grep, Glob, Agent, Task*), use your shell${readOnly ? '' : ' or apply_patch'} for the same effect, or skip the step.

The Claude session's context for this agent follows.`

const ACP_PREAMBLE = `You are running as a subagent inside a Claude Code session; a Claude model delegated this task to you and reads your final message as the result.
- Do file reads and searches with your own tools. No edits, shell, or Claude-side tools are available.

The Claude session's context for this agent follows.`

export const preambleFor = (type: { backend: Backend; sandbox: string }): string => type.backend === 'acp' ? ACP_PREAMBLE : codexPreamble(type.sandbox === 'read-only')

// Of the main session's first-message context, an implementer acts on the
// environment, the model and date lines, and the skill listing it loads through
// the relayed Skill tool. The rest (the main session's CLAUDE.md and memory,
// the deferred-tool list, git status of the main checkout) is orchestration
// for Claude main: 86k characters at the median, which pushed codex threads
// into auto-compaction. The target repo's own rules come from projectRules.
const IMPLEMENTER_CONTEXT = [/^# Environment\b/, /^You are powered by the model\b/, /^Today's date is\b/, /^The following skills are available for use with the Skill tool\b/]
const implementerContext = (api: readonly ApiMessage[]): string => {
  const segments = inheritedContext(api).match(/<system-reminder>[\s\S]*?<\/system-reminder>/g) ?? []
  const keep = (segment: string) => {
    const inner = segment.slice('<system-reminder>'.length, -'</system-reminder>'.length).trim()
    return IMPLEMENTER_CONTEXT.some(re => re.test(inner))
  }
  return segments.filter(keep).join('\n\n')
}

const IMPLEMENTER_ROLE = `## Your role: implement one settled change
The brief names a change already decided. Carry it out in this order:
1. Baseline: run the brief's verify command before editing, and record its pass and fail counts.
2. Preserve every HEAD behaviour the brief does not name as changing.
3. Grep every caller of each export you change, and update each caller that has to move with it.
4. Reuse the nearest existing helper or sibling pattern, and name it in your report.
5. Keep the diff minimal, with new code placed in the base file's existing order.
6. Report done once the verify command passes at or above the baseline, with a checklist of every brief item and the file:line that satisfies it.
7. Stage your changes with git add and leave every commit to the Claude session: the sandbox blocks the signing socket, so a commit made here fails.
Write to the owner's agent rules, style rules and the target repository's rules below; a reviewer grades the change against them.`

// Both deployed by nix/home/default.nix. Codex runs in an isolated CODEX_HOME,
// so ~/.codex/AGENTS.md never loads: the owner's agent-agnostic rules come from
// here, without the Claude-only appendix. code-reviewer grades against the same style file.
const AGENT_RULES_PATH = '.claude/shared/agent-rules.md'
const STYLE_RULES_PATH = '.claude/shared/style-rules.md'

// A repo's rule files from its git toplevel down to the root, read in that order.
const RULE_FILES = ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md']

type Run = EngineInterface['process']['run']

const dirsFromTop = async (run: Run, root: string): Promise<string[]> => {
  try {
    const r = await run(['git', 'rev-parse', '--show-toplevel', '--show-prefix'], { cwd: root })
    const [top = '', prefix = ''] = r.stdout.split('\n')
    if (r.exitCode !== 0 || !top) return [root]
    const parts = prefix.split('/').filter(Boolean)
    return [top, ...parts.map((_, i) => [top, ...parts.slice(0, i + 1)].join('/'))]
  } catch {
    return [root]
  }
}

const realpaths = async (run: Run, paths: readonly string[]): Promise<string[]> => {
  if (!paths.length) return []
  try {
    const r = await run(['realpath', ...paths], { cwd: '/' })
    const resolved = r.stdout.split('\n').filter(Boolean)
    return r.exitCode === 0 && resolved.length === paths.length ? resolved : [...paths]
  } catch {
    return [...paths]
  }
}

const existing = async ($: EngineInterface, paths: readonly string[]) =>
  (await Promise.all(paths.map(async p => (await $.fs.exists(p).catch(() => false)) ? p : undefined))).filter((p): p is string => p !== undefined)

type Log = (line: string) => void

// An unreadable rule file costs the thread that file, not the step.
const readOrSkip = async ($: EngineInterface, path: string, what: string, log: Log): Promise<string | undefined> => {
  try {
    return await $.fs.read(path)
  } catch (err) {
    log(`cannot read ${what} at ${path}; the codex thread starts without it: ${String(err)}`)
    return undefined
  }
}

// The inherited context carries the main session's project file, not the
// worktree's: in 110 of 268 measured rollouts the target repo's CLAUDE.md or
// AGENTS.md reached codex by no path. codex-config.mjs turns codex's own
// AGENTS.md loading off (project_doc_max_bytes = 0), so this is the single
// path and nothing arrives twice. A line that is only `@path` imports that file
// in place, one level deep, as Claude Code reads it; a file already emitted
// (CLAUDE.md as `@AGENTS.md`) is not repeated.
const projectRules = async ($: EngineInterface, roots: readonly string[], log: Log): Promise<string> => {
  const run: Run = (argv, init) => $.process.run(argv, init)
  const home = (await $.env.get('HOME')) ?? ''
  const dirs = [...new Set((await Promise.all(roots.map(root => dirsFromTop(run, root)))).flat())]
  const files = await existing($, dirs.flatMap(dir => RULE_FILES.map(f => `${dir}/${f}`)))
  const real = await realpaths(run, files)
  const seen = new Set<string>()
  const claim = (realPath: string) => !seen.has(realPath) && seen.add(realPath).has(realPath)
  const sections: string[] = []
  for (const [i, path] of files.entries()) {
    if (!claim(real[i] ?? path)) continue
    const dir = path.slice(0, path.lastIndexOf('/'))
    const content = await readOrSkip($, path, 'a repository rule file', log)
    if (content === undefined) continue
    const lines = content.split('\n')
    const targets = lines.map(line => {
      const target = /^@(\S+)\s*$/.exec(line)?.[1]
      if (target === undefined) return undefined
      return target.startsWith('~/') ? `${home}${target.slice(1)}` : target.startsWith('/') ? target : `${dir}/${target}`
    })
    const present = await existing($, targets.filter((p): p is string => p !== undefined))
    const presentReal = await realpaths(run, present)
    const realOf = new Map(present.map((p, j) => [p, presentReal[j] ?? p]))
    const expanded: string[] = []
    for (const [j, line] of lines.entries()) {
      const target = targets[j]
      const targetReal = target === undefined ? undefined : realOf.get(target)
      if (target === undefined || targetReal === undefined) expanded.push(line)
      else if (claim(targetReal)) {
        const imported = await readOrSkip($, target, `the file ${path} imports`, log)
        if (imported !== undefined) expanded.push(imported)
      }
    }
    const text = expanded.join('\n').trim()
    if (text) sections.push(`Contents of ${path}:\n${text}`)
  }
  return sections.join('\n\n')
}

const sharedRules = async ($: EngineInterface, rel: string, what: string, log: Log): Promise<string> =>
  ((await readOrSkip($, `${(await $.env.get('HOME')) ?? ''}/${rel}`, what, log)) ?? '').trim()

// The first step's developer instructions: tool mapping, the implementer's
// share of the inherited context, the role, the owner's agent rules, the style
// rules the reviewer grades against, and the rules of every repo the agent writes.
export const developerInstructions = async ($: EngineInterface, api: readonly ApiMessage[], roots: readonly string[], type: { backend: Backend; sandbox: string }, log: Log): Promise<string> => {
  const parts = [
    preambleFor(type),
    implementerContext(api),
    type.backend !== 'acp' && type.sandbox === 'workspace-write' ? IMPLEMENTER_ROLE : '',
    await sharedRules($, AGENT_RULES_PATH, "the owner's agent rules", log),
    await sharedRules($, STYLE_RULES_PATH, 'the style rules', log),
    await projectRules($, roots, log),
  ]
  return parts.filter(Boolean).join('\n\n')
}

// In auto mode the harness delivers a subagent's report only through a
// SubagentHandback call and drops its final text, so the mod makes that call
// with codex's answer; codex itself never sees the tool. `handback` holds the
// report until the call's result shows whether it was delivered.
const HANDBACK = 'SubagentHandback'
type Agent = { type: TypeName; cwd: string; writableRoots: string[]; threadId?: string; waiting?: { toolUseId: string; callId: string }; relay?: Relay; handback?: { toolUseId: string; text: string } }
export type StepMeta = { threadId: string; model?: string; resumed: boolean; bridgePid: number; codexPid: number }
type CodexUsage = { inputTokens: number; cachedInputTokens: number; cacheWriteInputTokens?: number; outputTokens: number; reasoningOutputTokens: number; totalTokens: number }
type StepResult = StepMeta & { usage?: CodexUsage | null } & ({ toolCall: { callId: string; tool: string; arguments: unknown } } | { final: { text: string; status?: string; errors: string[] } })
type StepEvent = StepResult | (StepMeta & { error: string })
export type StepReply = { pending: true } | StepEvent | { error: string }

const claudeUsage = (usage: CodexUsage | null | undefined, model: string): TurnUsage | null => usage ? {
  input_tokens: Math.max(0, usage.inputTokens - usage.cachedInputTokens - (usage.cacheWriteInputTokens ?? 0)),
  output_tokens: usage.outputTokens,
  cache_read_input_tokens: usage.cachedInputTokens,
  cache_creation_input_tokens: usage.cacheWriteInputTokens ?? 0,
  model,
} : null

type ApiBlock = { type: string; id?: string; name?: string; text?: string; input?: { message?: unknown }; tool_use_id?: string; content?: unknown; is_error?: boolean; toolDenialKind?: string }

// $.http.fetch's text for a socket nothing listens on (missing, or left by a
// dead bridge). Its 30 s "aborted: no complete answer" is not one: that bridge
// is alive, and a second one would run the same prompt again.
export const unreachable = (err: unknown) => /\bfailed: .*(FailedToOpenSocket|ConnectionRefused|ECONNREFUSED|ENOENT)/.test(String(err))

export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let interrupt = () => {}
  const aborted = new Promise<never>((_, reject) => {
    interrupt = () => reject(new Error('interrupted'))
    if (signal.aborted) interrupt()
    else signal.addEventListener('abort', interrupt, { once: true })
  })
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener('abort', interrupt))
}

export const interrupted = (err: unknown) => err instanceof Error && err.message === 'interrupted'

// The harness aborts a subagent whose stream yields nothing for 600 s, and
// codex can think longer than that without a tool call. Every chunk the turn
// streams counts as progress; an empty thinking chunk is the one the
// transcript does not keep, so the answer stays clean. Pass $.clock.after,
// not $.clock.sleep: a sleep is charged to the dispatch's own time budget.
export const KEEPALIVE_MS = 30_000

export async function* keepalive<T>(work: Promise<T>, signal: AbortSignal, onBeat: () => void, after: TimerCall, intervalMs = KEEPALIVE_MS): AsyncGenerator<TurnStepChunk, T> {
  const settled = work.then(value => ({ value }), (error: unknown) => ({ error }))
  for (;;) {
    let timer: Timer | undefined
    const beat = new Promise<'beat'>(resolve => { timer = after(intervalMs, () => resolve('beat')) })
    const r = await abortable(Promise.race([settled, beat]), signal).finally(() => timer?.cancel())
    if (r === 'beat') {
      onBeat()
      yield { kind: 'thinking', index: 0, text: '' }
      continue
    }
    if ('error' in r) throw r.error
    return r.value
  }
}

export const MAX_WAIT_RETRIES = 3

export async function settlePending(
  reply: StepReply,
  wait: () => Promise<StepReply>,
  onRetry: (err: unknown) => void,
  health: () => Promise<unknown> = async () => {},
): Promise<StepResult> {
  let current = reply
  let retries = 0
  while ('pending' in current) {
    try {
      current = await wait()
    } catch (err) {
      if (!/aborted: no complete answer/.test(String(err))) throw err
      if (retries >= MAX_WAIT_RETRIES) throw new Error(`bridge /wait gave up after ${MAX_WAIT_RETRIES} retries; last error: ${String(err)}`)
      onRetry(err)
      try {
        await health()
      } catch (healthErr) {
        throw new Error(`bridge /wait health check failed after ${retries + 1} retries: ${String(healthErr)}; last /wait error: ${String(err)}`)
      }
      retries++
    }
  }
  if ('error' in current) throw new Error(`bridge: ${current.error}`)
  return current
}

type BridgeChunk = { stream: string; text: string; exitCode?: unknown; signal?: unknown }
const BRIDGE_STARTUP_TIMEOUT_MS = 15_000
// How long an unregistered codex step waits for in-flight spawns to register it.
const SPAWN_WAIT_MS = 5_000
// A hook's own time per dispatch is 10 s (HookBudget.ms), and an await on
// anything but a `$` call or `next` spends it. Such a wait stops this far short
// of the budget, so the step ends itself before the engine deems the hook absent.
const BUDGET_RESERVE_MS = 2_000

function processStatus(err: unknown): string {
  if (!err || typeof err !== 'object') return 'exit code=unknown'
  const e = err as { exitCode?: unknown; code?: unknown; signal?: unknown }
  const code = e.exitCode ?? e.code
  return `${code === undefined ? 'exit code=unknown' : `exit code=${String(code)}`}${e.signal ? ` signal=${String(e.signal)}` : ''}`
}

// `after` is $.clock.after: the hook environment declares no setTimeout.
export function bridgeReady(events: AsyncIterable<BridgeChunk>, after: TimerCall, timeoutMs = BRIDGE_STARTUP_TIMEOUT_MS): Promise<void> {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
  let stderrTail = ''
  let status = 'exit code=unknown'
  let settled = false
  let timer: Timer | undefined
  const finish = (error?: Error) => {
    if (settled) return
    settled = true
    timer?.cancel()
    if (error) reject(error)
    else resolve()
  }
  timer = after(timeoutMs, () => finish(new Error(`codex bridge startup timed out after ${timeoutMs}ms; exit code=unknown; stderr tail: ${stderrTail || '(empty)'}`)))
  void (async () => {
    try {
      for await (const { stream, text } of events) {
        if (stream === 'stderr') stderrTail = (stderrTail + text).slice(-2000)
        if (stream === 'exit') status = `${text || 'exit'}${status === 'exit code=unknown' ? '' : `; ${status}`}`
        if (stream === 'stdout' && text.includes('"ready":true')) finish()
      }
      finish(new Error(`codex bridge exited before ready; ${status}; stderr tail: ${stderrTail || '(empty)'}`))
    } catch (err) {
      finish(new Error(`codex bridge failed before ready; ${processStatus(err)}; ${String(err)}; stderr tail: ${stderrTail || '(empty)'}`))
    }
  })()
  return promise
}

// cyrb53: the fingerprint only has to tell one bridge source from another.
export function contentHash(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0')
}

// The bridge's source as this module sees it on disk. A bridge outlives a
// module reload, so a bridge whose /health reports another fingerprint runs
// code this module was not written against. Each fingerprint covers every file
// its backend bridge loads at startup.
export const bridgeSource = ($: EngineInterface, backend: Backend = 'codex') => `${$.plugin.root}/daemon/${backend === 'codex' ? 'codex' : 'acp'}-bridge.mjs`
export const bridgeConfigSource = ($: EngineInterface) => `${$.plugin.root}/daemon/codex-config.mjs`
export const UNREAD_FINGERPRINT = 'unread'
export async function bridgeFingerprint($: EngineInterface, backend: Backend = 'codex'): Promise<string> {
  try {
    const sources = backend === 'codex' ? [bridgeSource($, backend), bridgeConfigSource($)] : [bridgeSource($, backend)]
    return contentHash((await Promise.all(sources.map(p => $.fs.read(p)))).join('\0'))
  } catch (err) {
    // An unreadable source must not keep the bridge from starting; it only skips the staleness check.
    $.ui.log(`[hetero-subagents] cannot fingerprint ${bridgeSource($, backend)}: ${String(err)}`, { to: 'debug' })
    return UNREAD_FINGERPRINT
  }
}

// A bridge for the session's life; resolves once it listens. A step calls this
// again when nothing listens on the socket (the bridge or codex died), or when
// the bridge runs stale code; the new bridge takes over the socket (the old one
// exits once its socket is replaced) and resumes threads from the threadId the step sends.
function startBridge($: EngineInterface, backend: Backend, sock: string, onFail: (ready: Promise<void>) => void): Promise<void> {
  let stop: (() => void) | undefined
  async function* output() {
    const argv = ['node', bridgeSource($, backend), sock, await bridgeFingerprint($, backend)]
    if (backend === 'codex') argv.push(String(MODEL_AUTO_COMPACT_TOKEN_LIMIT))
    const bridge = await $.process.spawn({ argv })
    stop = () => {
      try { (bridge as unknown as { kill?: (signal?: string) => void }).kill?.('SIGTERM') } catch (err) { $.ui.log(`[codex-bridge] failed to stop after startup failure: ${String(err)}`, { to: 'debug' }) }
    }
    for await (const chunk of bridge) {
      const { stream, text } = chunk
      // $.ui.log drops any text over 4096 characters, so long bridge lines go in pieces.
      for (const line of text.trimEnd().split('\n'))
        for (let i = 0; i < line.length; i += 3900) $.ui.log(`[codex-bridge ${stream}] ${line.slice(i, i + 3900)}`, { to: 'debug' })
      yield chunk
    }
    const status = bridge as unknown as { exitCode?: unknown; code?: unknown; signal?: unknown }
    yield { stream: 'exit', text: processStatus(status), exitCode: status.exitCode ?? status.code, signal: status.signal }
    $.ui.log('[codex-bridge] exited', { to: 'debug' })
  }
  const ready = bridgeReady(output(), (ms, fn) => $.clock.after(ms, fn))
  void ready.catch(() => { stop?.(); onFail(ready) })
  return ready
}

type BridgeState = { sock: string; ready?: Promise<void>; verified?: Promise<void> }
export const resetBridgeStates = (bridges: Record<Backend, BridgeState>, codexSock: string): void => {
  bridges.codex = { sock: codexSock }
  bridges.acp = { sock: '' }
}

async function ensureBridge($: EngineInterface, backend: Backend, bridge: BridgeState): Promise<BridgeState & { ready: Promise<void> }> {
  bridge.sock ||= await socketPath($, backend)
  if (!bridge.ready) {
    const ready = startBridge($, backend, bridge.sock, failed => { if (bridge.ready === failed) bridge.ready = undefined })
    bridge.ready = ready
  }
  return bridge as BridgeState & { ready: Promise<void> }
}

async function socketPath($: EngineInterface, backend: Backend = 'codex'): Promise<string> {
  const home = (await $.env.get('HOME')) ?? '/tmp'
  const suffix = backend === 'codex' ? '' : `-${backend}`
  return `${home}/.claude-work/run/codex-subagent-${await $.session.id()}${suffix}.sock`
}

// What one load of this module keeps: a hot reload starts it over.
type ModState = {
  hookLog?: { path: string; text: string }
  logChain: Promise<void>
  // Each agent's definition (`hetero-subagents:codex:gpt-6-luna`, `general-purpose`, ...), by id.
  subagentTypes: Map<string, string>
}

// The hook-side log beside the bridge's: `$.fs.write` replaces a whole file,
// so the module keeps the text and writes it back, cut to its newest half
// once it passes LOG_MAX.
const LOG_MAX = 1 << 20
function diag(st: ModState, $: EngineInterface, line: string): void {
  try { $.ui.log(`[hetero-subagents] ${line}`, { to: 'debug' }) } catch {}
  st.logChain = st.logChain.then(async () => {
    if (!st.hookLog) {
      const path = (await socketPath($)).replace(/\.sock$/, '.hook.log')
      st.hookLog = { path, text: await $.fs.read(path).catch(() => '') }
    }
    st.hookLog.text += `${new Date().toISOString()} ${line}\n`
    if (st.hookLog.text.length > LOG_MAX) st.hookLog.text = st.hookLog.text.slice(-(LOG_MAX >> 1))
    await $.fs.write(st.hookLog.path, st.hookLog.text)
  }).catch(() => {})
}

export const agentDescription = (type: (typeof TYPES)[TypeName]): string => type.backend === 'acp'
  ? `Runs the task on ${type.model} through Google Antigravity (read and search tools only; no edits, shell, or Claude-side tools; ${type.blurb}). SendMessage continues the same ACP session.`
  : `Runs the task on OpenAI ${type.model} at ${type.effort} effort in the ${type.sandbox} sandbox through Codex (${type.sandbox === 'read-only' ? "codex's own read-only shell" : "codex's own shell and edit tools"}, plus this session's read-only MCP tools and skills relayed; ${type.blurb}). SendMessage continues the same codex thread.`

export const routingContext = () => [
  '## Non-Claude agent types (hetero-subagents)',
  "- Pick by tool reach first: a workspace-write codex type gets its own shell, apply_patch and this session's read-only MCP tools; a read-only codex type gets a read-only shell; an agy type gets no Claude-side tools; device UI, Artifact and write-capable MCP work stays with a Claude worker.",
  '- Send codex a unit worth its fixed ~25-30k-token thread cost (several files or 10+ tool calls); a smaller edit goes to a haiku or sonnet worker.',
  ...Object.entries(TYPES).map(([name, type]) => `- \`hetero-subagents:${name}\`: ${type.blurb}`),
  "- Verify each non-Claude report before adopting it: rerun its Done-when command, or open each quoted file:line; these models' cards record omitted obstacles in their reports.",
].join('\n')

export const agentPrompt = (type: (typeof TYPES)[TypeName]): string => type.backend === 'acp'
  ? 'This agent is served by Google Antigravity over ACP; this prompt is never sent to a Claude model.'
  : 'This agent is served by Codex; this prompt is never sent to a Claude model.'

async function subagentTypeOf(st: ModState, $: EngineInterface, agents: ReadonlyMap<string, Agent>, agentId: string | undefined): Promise<string | undefined> {
  if (!agentId) return undefined
  const known = agents.get(agentId)
  if (known) return `${PREFIX}${known.type}`
  if (!st.subagentTypes.has(agentId)) {
    try {
      for (const a of await $.agent.list()) st.subagentTypes.set(a.id, a.type)
    } catch (err) {
      diag(st, $, `agent list failed while classifying ${agentId}: ${String(err)}`)
    }
  }
  return st.subagentTypes.get(agentId)
}

const writableFix = 'add a line `writable: /abs/repo, /abs/other-worktree` to the brief naming every directory the worker must write'
const doneWhenFix = 'add a line `Done when: <a failing test that must pass, or a concrete input -> output>` to the brief'
// A brief that writes code names its finish line: a worker left to judge done for itself stops at a partial implementation.
export const doneWhenError = (prompt: string, writableRoots: readonly string[]) =>
  writableRoots.length && !/^Done when:[ \t]*\S/m.test(prompt) ? `Codex subagent spawn denied: prompt is missing the required Done when: line; ${doneWhenFix}.` : undefined

async function writableRootsFromPrompt($: EngineInterface, prompt: string, cwd: string, required: boolean): Promise<{ writableRoots?: string[]; error?: string }> {
  const writableLine = /^writable:[ \t]*(.+)$/m.exec(prompt)?.[1]
  if (writableLine === undefined)
    return required ? { error: `Codex subagent spawn denied: prompt is missing the required writable: line; ${writableFix}.` } : {}
  const writableRoots = writableLine.split(',').map(root => root.trim())
  const nonAbsolute = writableRoots.filter(root => !root.startsWith('/'))
  if (nonAbsolute.length)
    return { error: `Codex subagent spawn denied: writable paths must be absolute; offending path(s): ${nonAbsolute.map(root => `\`${root || '<empty>'}\``).join(', ')}; ${writableFix}.` }
  const nonDirectories = (await Promise.all(writableRoots.map(async root => {
    try {
      const result = await $.process.run(['test', '-d', root], { cwd })
      return result.exitCode === 0 ? undefined : root
    } catch {
      return root
    }
  }))).filter((root): root is string => root !== undefined)
  if (nonDirectories.length)
    return { error: `Codex subagent spawn denied: writable path(s) must be existing directories; offending path(s): ${nonDirectories.map(root => `\`${root}\``).join(', ')}; ${writableFix}.` }
  return { writableRoots }
}

export const register: Register = (on) => {
  const st: ModState = { logChain: Promise.resolve(), subagentTypes: new Map() }
  const agents = new Map<string, Agent>()
  // Messages delivered to a codex agent and not yet handed to codex, by agent id.
  const inbox = new Map<string, string[]>()
  // Codex spawns whose next(e) has not resolved yet.
  const spawning = new Set<Promise<void>>()
  // The first block index each codex step has not yielded yet: the turn.step
  // .catch handler writes its error there, past the chunks the failed hook left.
  const freeBlock = new Map<string, number>()
  const stepKey = (e: { agentId?: string; turnId: string; index: number }) => `${e.agentId ?? ''}|${e.turnId}|${e.index}`
  // Agents a step has claimed for codex: the .catch handler reads it without awaiting.
  const claimed = new Set<string>()
  const mainSessions = new Set<string>()

  on('session.receive', async ($, e, next) => {
    const r = await next(e)
    const text = r.text?.trim()
    if (e.agentId && text && agents.has(e.agentId)) inbox.set(e.agentId, [...(inbox.get(e.agentId) ?? []), text])
    return r
  })

  on('session.compact', async ($, e, next) => {
    const subagentType = await subagentTypeOf(st, $, agents, e.agentId)
    if (!subagentType?.startsWith(PREFIX)) return next(e)
    if (!Array.isArray(e.messages)) return { skip: 'codex agent compaction needs messages' }
    const messages = e.messages
    const lastAssistant = messages.findLastIndex(message => message.role === 'assistant')
    return { messages: messages.slice(Math.max(0, lastAssistant)) }
  })

  const bridges: Record<Backend, BridgeState> = { codex: { sock: '' }, acp: { sock: '' } }

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    if (e.agentId === undefined) mainSessions.add(await $.session.id())
    // The bridge's schema-harvest child is a `claude -p` that never reaches the
    // API; were this plugin installed there, it would start a bridge of its own.
    if ((await $.env.get('CODEX_SUBAGENT_HARVEST')) === '1') return started
    resetBridgeStates(bridges, await socketPath($, 'codex'))
    await ensureBridge($, 'codex', bridges.codex)
    return started
  })

  on('prompt.compose', { model: /.*/ }, async ($, e, next) => {
    const result = await next(e)
    if (!mainSessions.has(await $.session.id()) || e.traits.includes('bare')) return result
    return { ...result, sections: [...result.sections, { id: 'hetero-subagents:routing', text: routingContext(), scope: 'session' as const }] }
  })

  on('agent.spawn', async ($, e, next) => {
    const type = typeOf(e.subagentType)
    if (!type) return next(e)
    // The first step can race both writable-root checks and next(e), so track the whole spawn.
    let done!: () => void
    const spawned = new Promise<void>(resolve => { done = resolve })
    spawning.add(spawned)
    let r: Awaited<ReturnType<typeof next>>
    let cwd: string
    let writableRoots: string[] = []
    try {
      // T3 Code (CLAUDE_CODE_ENTRYPOINT=t3-code) cannot run these types; its own delegate_task reaches Codex.
      if ((await $.env.get('CLAUDE_CODE_ENTRYPOINT').catch(() => undefined)) === 't3-code') {
        return { deny: `${e.subagentType} does not run in T3 Code; send this unit through T3 Code's delegate_task with a codex model from orchestrator_capabilities, keeping the same brief.` }
      }
      const spawnCwd = e.cwd ?? await $.session.cwd()
      if (TYPES[type].sandbox === 'read-only') {
        writableRoots = [await workspaceRoot((argv, init) => $.process.run(argv, init), spawnCwd)]
      } else {
        const parsed = await writableRootsFromPrompt($, e.prompt, spawnCwd, true)
        if (parsed.error) return { deny: parsed.error }
        const doneWhen = doneWhenError(e.prompt, parsed.writableRoots ?? [])
        if (doneWhen) return { deny: doneWhen }
        writableRoots = parsed.writableRoots ?? []
      }
      cwd = writableRoots[0]
      r = await next(e)
      if (r.agentId) { agents.set(r.agentId, { type, cwd, writableRoots }); st.subagentTypes.set(r.agentId, e.subagentType) }
    } finally {
      spawning.delete(spawned)
      done()
    }
    if (r.agentId) {
      try {
        const backend = TYPES[type].backend
        const bridge = await ensureBridge($, backend, bridges[backend])
        await abortable(bridge.ready, next.signal)
        const res = await $.http.fetch('http://codex-bridge/remember', {
          method: 'POST', socketPath: bridge.sock, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: r.agentId, type, cwd, writableRoots }),
        })
        if (!res.ok) throw new Error(`bridge POST /remember ${res.status}: ${res.text.slice(0, 2000)}`)
      } catch (err) {
        diag(st, $, `could not persist ${r.agentId}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return r
  })

  on('turn.step', async function* ($, e, next) {
    const agentId = e.agentId
    const key = stepKey(e)
    freeBlock.delete(key)
    for (const k of freeBlock.keys()) { if (freeBlock.size < 64) break; freeBlock.delete(k) }
    const used = (index: number) => { freeBlock.set(key, Math.max(freeBlock.get(key) ?? 0, index + 1)) }
    const finish = (text: string, index = 0) => { used(index); return endTurn(e, text, index) }
    // `work` is no `$` call, so waiting on it is charged to this hook's budget:
    // once what the budget spares has passed, `onExpiry` settles it instead.
    const withinBudget = <T>(work: Promise<T>, capMs: number, onExpiry: () => T): Promise<T> => {
      let timer: Timer | undefined
      const expired = new Promise<T>((resolve, reject) => {
        timer = $.clock.after(Math.max(0, Math.min(capMs, next.budget.remainingMs - BUDGET_RESERVE_MS)), () => {
          try { resolve(onExpiry()) } catch (err) { reject(err) }
        })
      })
      return Promise.race([work, expired]).finally(() => timer?.cancel())
    }
    const bridgeUp = (ready: Promise<void>) => withinBudget(abortable(ready, next.signal), Infinity, () => {
      throw new Error(`the codex bridge is still starting after this step's time budget (${next.budget.ms} ms)`)
    })
    let agent = agentId ? agents.get(agentId) : undefined
    if (!agent && agentId && spawning.size) {
      // This may be the first step of a codex spawn still inside next(e); a
      // spawn that never resolves must not hold the step, so the wait is bounded.
      await withinBudget(Promise.all(spawning).then(() => {}), SPAWN_WAIT_MS, () => {})
      agent = agents.get(agentId)
    }
    const subagentType = await subagentTypeOf(st, $, agents, agentId)
    const claim: Claim = agent ? { ours: true, type: agent.type } : codexClaim(e.model, subagentType)
    if (claim.ours && agentId) claimed.add(agentId)
    const cause = `model=${e.model} type=${subagentType ?? '(unknown)'}`
    const backend = claim.type ? TYPES[claim.type].backend : 'codex'
    let bridge = bridges[backend]
    const post = (route: string, payload: unknown) =>
      $.http.fetch(`http://codex-bridge${route}`, { method: 'POST', socketPath: bridge.sock, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
    let rebuilt = false
    if (!agent && agentId) {
      let found = false
      try {
        bridge = await ensureBridge($, backend, bridge)
        await bridgeUp(bridge.ready)
        const res = await abortable(post('/recover', { key: agentId }), next.signal)
        if (!res.ok) throw new Error(`bridge POST /recover ${res.status}: ${res.text.slice(0, 2000)}`)
        const recovered = JSON.parse(res.text) as { found?: boolean; type?: TypeName; cwd?: string; writableRoots?: string[]; threadId?: string }
        found = recovered.found === true
        if (found && recovered.type && recovered.cwd) {
          const writableRoots = recovered.writableRoots?.length ? recovered.writableRoots : [recovered.cwd]
          agent = { type: recovered.type, cwd: writableRoots[0], writableRoots, threadId: recovered.threadId }
        }
      } catch (err) {
        diag(st, $, `recovery lookup failed for ${agentId} (${cause}): ${String(err)}`)
        if (claim.ours) return yield* finish(`[hetero-subagents error] cannot reach the bridge to recover ${agentId}: ${err instanceof Error ? err.message : String(err)}; send the message again`)
      }
      // Neither this module nor the bridge has seen the spawn: the agent's
      // type (or its model) names the codex type, and the session's repo root
      // is the cwd the spawn would pick.
      if (!agent && !found && claim.ours) {
        if (!claim.type) {
          diag(st, $, `${agentId} is a codex step no type serves (${cause})`)
          return yield* finish(`[hetero-subagents error] cannot serve ${agentId} on codex: neither its agent type nor its model names a hetero-subagents type (${cause}); this step was not sent to Claude`)
        }
        try {
          const cwd = await workspaceRoot((argv, init) => $.process.run(argv, init), await $.session.cwd())
          agent = { type: claim.type, cwd, writableRoots: [cwd] }
          rebuilt = true
          diag(st, $, `${agentId} unknown to spawn and bridge; serving it as ${claim.type} in ${agent.cwd} (${cause})`)
        } catch (err) {
          return yield* finish(`[hetero-subagents error] cannot recover ${agentId ??'(unknown agent)'}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (agent && agentId) agents.set(agentId, agent)
    }
    if (!agent || !agentId) {
      if (claim.ours) {
        diag(st, $, `ending an unservable codex step for ${agentId ?? '(no agent id)'} (${cause})`)
        return yield* finish(agentId ? `[hetero-subagents error] cannot recover ${agentId} (${cause})` : `[hetero-subagents error] ${e.model} step carries no agent id`)
      }
      return yield* next(e)
    }
    if (next.signal.aborted) return yield* finish('[hetero-subagents error] interrupted')
    const onAbort = () => { void post('/interrupt', { key: agentId }).catch(err => diag(st, $, `interrupt failed: ${String(err)}`)) }
    next.signal.addEventListener('abort', onAbort)
    // Block 0 holds the keepalive's thinking once it beats; the answer then streams in block 1.
    let block = 0
    const ask = async (route: string, payload: unknown) => {
      const res = await abortable(post(route, payload), next.signal)
      if (!res.ok) throw new Error(`bridge POST ${route} ${res.status}: ${res.text.slice(0, 2000)}`)
      const r = JSON.parse(res.text) as StepReply
      if ('error' in r) throw new Error(`bridge: ${r.error}`)
      return r
    }

    // The bridge routes /health for GET only; every other route is a POST.
    const getHealth = () => abortable($.http.fetch('http://codex-bridge/health', { method: 'GET', socketPath: bridge.sock }), next.signal)

    const settle = (reply: StepReply): Promise<StepResult> => settlePending(
      reply,
      () => ask('/wait', { key: agentId }),
      err => diag(st, $, `/wait failed (${String(err)}); retrying`),
      async () => {
        const res = await getHealth()
        if (!res.ok) throw new Error(`bridge GET /health ${res.status}: ${res.text.slice(0, 2000)}`)
      }
    )
    // True once the listening bridge runs this module's bridge source. A stale
    // bridge is replaced only while no other agent has a turn in it and this
    // step holds none of its tool calls; otherwise the next step checks again.
    const bridgeCurrent = async (body: Record<string, unknown>): Promise<boolean> => {
      const ready = bridge.ready
      if (!ready || bridge.verified === ready) return true
      const want = await bridgeFingerprint($, backend)
      if (want === UNREAD_FINGERPRINT) return true
      const res = await getHealth()
      if (!res.ok) {
        diag(st, $, `bridge GET /health ${res.status}: ${res.text.slice(0, 2000)}; cannot check its code, stepping through it`)
        return true
      }
      const health = JSON.parse(res.text) as { fingerprint?: string; busy?: string[]; threads?: [string, string | null][] }
      if (health.fingerprint === want) { bridge.verified = ready; return true }
      // A bridge from before /health reported `busy` still lists its threads;
      // any of those agents the engine shows running may be mid-turn in it.
      const known = new Set((health.threads ?? []).map(([key]) => key))
      const others = Array.isArray(health.busy)
        ? health.busy.filter(key => key !== agentId)
        : (await $.agent.list()).filter(a => a.id !== agentId && a.status === 'running' && known.has(a.id)).map(a => a.id)
      const holdsCall = body.toolResult !== undefined
      if (others.length || holdsCall) {
        diag(st, $, `bridge runs stale code (fingerprint ${health.fingerprint ?? '(none)'}, want ${want}); restart deferred: ${holdsCall ? `${agentId} answers a held tool call` : `turns running for ${others.join(', ')}`}`)
        return false
      }
      diag(st, $, `bridge runs stale code (fingerprint ${health.fingerprint ?? '(none)'}, want ${want}); replacing it`)
      const fresh = startBridge($, backend, bridge.sock, failed => { if (bridge.ready === failed) bridge.ready = undefined })
      bridge.ready = fresh
      await bridgeUp(fresh)
      bridge.verified = fresh
      return true
    }
    const step = async (body: Record<string, unknown>): Promise<StepResult> => {
      let submitted = false
      const roundTrip = async () => {
        bridge = await ensureBridge($, backend, bridge)
        await bridgeUp(bridge.ready)
        if (!(await bridgeCurrent(body)) && body.toolResult && body.prompt !== undefined) {
          // A stale bridge may ignore `prompt` beside `toolResult`; the message
          // rides in the tool's output instead, the one place it reaches codex.
          const result = body.toolResult as { contentItems: ContentItem[] }
          body.toolResult = { ...result, contentItems: [...result.contentItems, { type: 'inputText', text: body.prompt as string }] }
          delete body.prompt
        }
        const reply = await ask('/step', body)
        submitted = true
        return settle(reply)
      }
      try {
        return await roundTrip()
      } catch (err) {
        if (!unreachable(err) || submitted) throw err
        diag(st, $, `bridge unreachable (${String(err)}); restarting it`)
        const fresh = startBridge($, backend, bridge.sock, failed => { if (bridge.ready === failed) bridge.ready = undefined })
        bridge.ready = fresh
        await bridgeUp(fresh)
        return roundTrip()
      }
    }

    // A failure from here on reaches the .catch handler below, which ends the
    // turn as text: a failed hook would otherwise fall through to a Claude request.
    try {
      const api = await $.session.messages({ agentId, as: 'api' })
      if (!Array.isArray(api)) throw new Error(`cannot read agent ${agentId}'s messages: ${api.deny}`)
      const rows = await $.session.messages({ agentId })
      const prompt = Array.isArray(rows) ? pendingPrompt(rows) : undefined
      if (!agent.handback) {
        const last = api[api.length - 1]
        const handback = last?.role === 'assistant' ? (last.content as ApiBlock[]).find(b => b.type === 'tool_use' && b.name === HANDBACK && b.id && typeof b.input?.message === 'string') : undefined
        if (handback?.id) agent.handback = { toolUseId: handback.id, text: handback.input!.message as string }
      }
      // A delivered SubagentHandback ends the run with no step after it, so the
      // handback outlives it here; a user message after it is a SendMessage
      // resume, which must start a codex turn rather than replay the old ending.
      if (agent.handback && prompt !== undefined) agent.handback = undefined
      if (agent.handback) {
        // A refused or failed handback ends as plain text, which the harness then delivers.
        const { toolUseId, text } = agent.handback
        agent.handback = undefined
        return yield* finish(toolResultFor(api, toolUseId)?.success ? `(report delivered through ${HANDBACK})` : text)
      }
      agent.relay ??= relaySet(await $.tool.list())
      if (!agent.waiting) {
        const last = api[api.length - 1]
        const call = last?.role === 'assistant' ? (last.content as ApiBlock[]).find(b => b.type === 'tool_use' && b.id?.startsWith('toolu_codex_') && !b.id.startsWith('toolu_codex_handback_')) : undefined
        if (call?.id) agent.waiting = { toolUseId: call.id, callId: call.id.slice('toolu_codex_'.length) }
      }
      const type = TYPES[agent.type]
      const body: Record<string, unknown> = { key: agentId, agentType: agent.type, threadId: agent.threadId, cwd: agent.cwd, writableRoots: agent.writableRoots, model: type.model, effort: type.effort, sandbox: type.sandbox, mcpTools: agent.relay.mcp }
      const delivered = inbox.get(agentId) ?? []
      const answered = agent.waiting && toolResultFor(api, agent.waiting.toolUseId, delivered)
      if (agent.waiting && answered) {
        const { messages, ...result } = answered
        body.toolResult = { callId: agent.waiting.callId, ...result }
        // The bridge answers the call first, then steers this text into the running turn.
        if (messages) {
          body.prompt = messages.join('\n\n')
          const left = delivered.filter(d => !messages.some(m => m.includes(d)))
          if (left.length) inbox.set(agentId, left)
          else inbox.delete(agentId)
        }
      } else {
        inbox.delete(agentId)
        if (!prompt) throw new Error(`agent ${agentId} has neither a pending prompt nor the tool_result for ${agent.waiting?.toolUseId ?? '(none)'}`)
        if (!agent.threadId) {
          body.dynamicTools = agent.relay.tools
          body.developerInstructions = await developerInstructions($, api, [...new Set([...agent.writableRoots, agent.cwd])], type, line => diag(st, $, line))
        }
        body.prompt = prompt
      }
      if (typeof body.prompt === 'string') {
        const parsed = await writableRootsFromPrompt($, body.prompt, agent.cwd, false)
        if (parsed.error) throw new Error(parsed.error)
        if (parsed.writableRoots) { agent.writableRoots = parsed.writableRoots; body.writableRoots = parsed.writableRoots }
      }
      agent.waiting = undefined
      bridge = await ensureBridge($, backend, bridge)
      let reply = yield* keepalive(step(body), next.signal, () => { block = 1; used(0) }, (ms, fn) => $.clock.after(ms, fn))
      agent.threadId = reply.threadId
      let usage = claudeUsage(reply.usage, reply.model ?? type.model)

      for (;;) {
        if (!('toolCall' in reply)) break
        const { callId, tool, arguments: input } = reply.toolCall
        const name = agent.relay?.claudeName.get(tool)
        if (!name) {
          const failed: Record<string, unknown> = { key: agentId, agentType: agent.type, threadId: agent.threadId, cwd: agent.cwd, writableRoots: agent.writableRoots, model: type.model, effort: type.effort, sandbox: type.sandbox, toolResult: { callId, contentItems: [{ type: 'inputText', text: `tool not relayed: ${tool}` }], success: false } }
          reply = yield* keepalive(step(failed), next.signal, () => { block = 1; used(0) }, (ms, fn) => $.clock.after(ms, fn))
          agent.threadId = reply.threadId
          usage = claudeUsage(reply.usage, reply.model ?? type.model) ?? usage
          continue
        }
        const toolUseId = `toolu_codex_${callId.replace(/[^A-Za-z0-9_-]/g, '_')}`
        agent.waiting = { toolUseId, callId }
        used(block)
        const chunks: TurnStepChunk[] = [
          { kind: 'tool', index: block, id: toolUseId, name },
          { kind: 'input', index: block, json: JSON.stringify(input ?? {}) },
          { kind: 'stop', stopReason: 'tool_use', usage },
        ]
        for (const c of chunks) yield c
        return { turnId: e.turnId, index: e.index, answer: '', toolUses: [{ name, input }], stopReason: 'tool_use', usage } satisfies TurnStepResult
      }

      const f = 'final' in reply ? reply.final : { text: '', status: undefined, errors: ['bridge reply had neither toolCall nor final'] }
      const errors = f.errors.length ? `\n\n[codex errors] ${f.errors.join('\n')}` : ''
      const notice = rebuilt && api.some(m => m.role === 'assistant') ? '[hetero-subagents: the earlier codex thread was not recoverable; this answer comes from a fresh thread]\n\n' : ''
      const text = `${notice}${f.text}${errors}\n\n[hetero-subagents: model=${reply.model ?? '?'} thread=${reply.threadId}${reply.resumed ? ' (resumed)' : ''} codexPid=${reply.codexPid} bridgePid=${reply.bridgePid} status=${f.status}]`
      const toolUseId = `toolu_codex_handback_${reply.threadId.replace(/[^A-Za-z0-9_-]/g, '_')}_${e.turnId.replace(/[^A-Za-z0-9_-]/g, '_')}_${e.index}`
      agent.handback = { toolUseId, text }
      const input = { message: text }
      used(block)
      yield { kind: 'tool', index: block, id: toolUseId, name: HANDBACK }
      yield { kind: 'input', index: block, json: JSON.stringify(input) }
      yield { kind: 'stop', stopReason: 'tool_use', usage }
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [{ name: HANDBACK, input }], stopReason: 'tool_use', usage } satisfies TurnStepResult
    } finally {
      next.signal.removeEventListener('abort', onAbort)
    }
  }).catch(async function* ($, e, next) {
    // A codex step must never reach `next`: beneath it is the Claude request.
    // The hook classifies the step before anything in it can fail, so this
    // reads that verdict without awaiting; only a step that failed before then
    // asks $.agent.list, bounded well inside the 1 s grace.
    const agentId = e.agentId
    const known = agentId !== undefined && (claimed.has(agentId) || agents.has(agentId))
    let ours = known || codexClaim(e.model, agentId ? st.subagentTypes.get(agentId) : undefined).ours
    if (!ours && agentId && !st.subagentTypes.has(agentId)) {
      let timer: Timer | undefined
      const listed = await Promise.race([
        $.agent.list().catch(() => [] as { id: string; type: string }[]),
        new Promise<{ id: string; type: string }[]>(resolve => { timer = $.clock.after(300, () => resolve([])) }),
      ]).finally(() => timer?.cancel())
      ours = codexClaim(e.model, listed.find(a => a.id === agentId)?.type).ours
    }
    if (!ours) return yield* next(e)
    const key = stepKey(e)
    const index = freeBlock.get(key) ?? 0
    freeBlock.delete(key)
    const { kind, message } = next.error
    try { diag(st, $, `turn.step ${kind} for ${e.agentId ?? '(no agent id)'}: ${message ?? '(no message)'}`) } catch {}
    return yield* endTurn(e, `[hetero-subagents error] step hook ${kind}: ${message ?? '(no message)'}; send the message again`, index)
  })
}

async function* endTurn(e: { turnId: string; index: number }, text: string, block = 0): AsyncGenerator<TurnStepChunk, TurnStepResult> {
  yield { kind: 'text', index: block, text }
  yield { kind: 'stop', stopReason: 'end_turn', usage: null }
  return { turnId: e.turnId, index: e.index, answer: text, toolUses: [], stopReason: 'end_turn', usage: null }
}
