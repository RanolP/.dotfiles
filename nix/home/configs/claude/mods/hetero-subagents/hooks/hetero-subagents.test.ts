import { test, expect, mock, type MockClock } from 'claude-code/testing'
import type { AgentSpawnArgs, ApiMessage, HttpResponse, SessionCompactInput, SessionCompactResult, SessionMessage, TimerCall } from 'claude-code'
import { agentDescription, agentPrompt, bridgeFingerprint, bridgeReady, codexName, developerInstructions, doneWhenError, inheritedContext, keepalive, pendingPrompt, preambleFor, relaySet, resetBridgeStates, routingContext, settlePending, toolResultFor, typeForModel, typeOf, TYPES, unreachable, workspaceRoot } from './register'
import { codexConfig, writeConfigIfChanged } from '../daemon/codex-config.mjs'
import { beginAcpPrompt, decidePermission, finalAgentMessage, finalTurnText, handleAcpLine, installChildPending, interruptAcp, readOnlyMode, runAcpStep } from '../daemon/acp-bridge.mjs'

const LUNA = 'codex:gpt-6-luna' as const
const SOL = 'codex:gpt-6.1-sol' as const
const ASTRA = 'codex:gpt-6.2-astra' as const
const NEON = 'agy:gemini-4-neon-high' as const

const row = (role: 'user' | 'assistant', text: string, extra: Partial<SessionMessage> = {}): SessionMessage =>
  ({ ...extra, role, text, toolUses: extra.toolUses ?? [] })

// $.clock.after over the mock clock: the test's `$` has no clock noun to hand the module.
const timerOn = (clock: MockClock): TimerCall => (ms, fn) => {
  let live = true
  void clock.sleep(ms).then(() => { if (live) fn() })
  return { cancel: () => { live = false } }
}

// Regression: a SendMessage resume re-sends the original spawn prompt to codex
// instead of the follow-up, or a step after a tool-result row sends nothing.
test('pendingPrompt picks the newest real user message after the last answer', async () => {
  expect(pendingPrompt([row('user', 'print 2+2')])).toBe('print 2+2')
  expect(pendingPrompt([row('user', 'print 2+2'), row('assistant', '4'), row('user', 'now 3+3')])).toBe('now 3+3')
  expect(pendingPrompt([row('user', 'q'), row('assistant', '4')])).toBeUndefined()
  expect(pendingPrompt([row('user', 'ask'), row('user', '', { toolResults: [{ tool_use_id: 't', text: 'x', isError: false }] })])).toBe('ask')
  expect(pendingPrompt([row('assistant', 'old report'), row('user', 'new task', { toolResults: [{ tool_use_id: 'handback', text: 'old report', isError: true }] })])).toBe('new task')
})

// Regression: a Claude agent type gets hijacked into codex, or a codex type
// slips past and is sent to Claude with a dummy model.
test('typeOf claims only this plugin\'s registered types', async () => {
  expect(Object.keys(TYPES)).toContain('codex:gpt-6-luna')
  expect(typeOf('hetero-subagents:codex:gpt-6-luna')).toBe(LUNA)
  expect(typeOf('hetero-subagents:codex:gpt-6.1-sol')).toBe(SOL)
  expect(typeOf('hetero-subagents:codex:other')).toBeUndefined()
  expect(typeOf('general-purpose')).toBeUndefined()
})

test('decidePermission allows an edit inside a writable root', () => {
  expect(decidePermission({ name: 'write_file', kind: 'edit', locations: [{ path: '/repo/src/file.ts' }] }, { writableRoots: ['/repo'], tmpDir: '/tmp/session' })).toBe('allow')
})

test('decidePermission denies an edit under HOME outside writable roots', () => {
  expect(decidePermission({ name: 'write_file', kind: 'edit', locations: [{ path: '/home/test/private.txt' }] }, { writableRoots: ['/repo'], tmpDir: '/tmp/session' })).toBe('deny')
})

test('decidePermission allows an edit inside tmpDir', () => {
  expect(decidePermission({ name: 'write_file', kind: 'edit', locations: [{ path: '/tmp/session/output.txt' }] }, { writableRoots: ['/repo'], tmpDir: '/tmp/session' })).toBe('allow')
})

test('decidePermission denies a multi-location edit when one path is outside the roots', () => {
  expect(decidePermission({ name: 'write_file', kind: 'edit', locations: [{ path: '/repo/src/file.ts' }, { path: '/home/test/private.txt' }] }, { writableRoots: ['/repo'], tmpDir: '/tmp/session' })).toBe('deny')
})

test('decidePermission denies an unknown tool kind', () => {
  expect(decidePermission({ name: 'mystery', kind: 'other', locations: [] }, { writableRoots: ['/repo'], tmpDir: '/tmp/session' })).toBe('deny')
})

test('read-only agy permission denies execute and edits and allows reads and searches', () => {
  const session = { sandbox: 'read-only', writableRoots: ['/repo'], tmpDir: '/tmp/session' }
  expect(decidePermission({ name: 'run_command', kind: 'execute' }, session)).toBe('deny')
  expect(decidePermission({ name: 'write_file', kind: 'edit', locations: [{ path: '/repo/file.ts' }] }, session)).toBe('deny')
  expect(decidePermission({ name: 'read_file', kind: 'read', locations: [{ path: '/repo/file.ts' }] }, session)).toBe('allow')
  expect(decidePermission({ name: 'search_files', kind: 'search' }, session)).toBe('allow')
})

test('typeOf resolves agy models to ACP while reviewer and implementer models stay on Codex', () => {
  expect(typeOf('hetero-subagents:agy:gemini-4-neon-high')).toBe(NEON)
  expect(TYPES[NEON].backend).toBe('acp')
  expect(typeOf('hetero-subagents:codex:gpt-6.2-astra')).toBe(ASTRA)
  expect(TYPES[ASTRA].backend).toBe('codex')
  expect(typeOf('hetero-subagents:codex:gpt-6.1-sol')).toBe(SOL)
  expect(TYPES[SOL].backend).toBe('codex')
})

test('ACP line handling answers request_permission from decidePermission without launching agy', () => {
  const written: Record<string, unknown>[] = []
  const stdout = { write: (line: string) => { written.push(JSON.parse(line) as Record<string, unknown>) } }
  const write = (message: Record<string, unknown>) => stdout.write(`${JSON.stringify(message)}\n`)
  handleAcpLine(JSON.stringify({
    jsonrpc: '2.0',
    id: 'permission-1',
    method: 'session/request_permission',
    params: {
      sessionId: 'session-1',
      toolCall: { name: 'write_file', kind: 'edit', locations: [{ path: '/home/test/private.txt' }] },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    },
  }), {
    pending: new Map(),
    sessions: new Map([['session-1', { writableRoots: ['/repo'], tmpDir: '/tmp/session', messages: [] }]]),
    write,
    log: () => {},
  })
  expect(written).toEqual([{ jsonrpc: '2.0', id: 'permission-1', result: { outcome: { outcome: 'selected', optionId: 'deny' } } }])
})

test('ACP registrations describe Antigravity tools and session continuity', () => {
  expect(agentDescription(TYPES[NEON])).toBe("Runs the task on gemini-4-neon-high through Google Antigravity (read and search tools only; no edits, shell, or Claude-side tools; read-only long-context reader (256k+ tokens of input) and second security reviewer; each finding carries file:line and the quoted line, which the caller checks). SendMessage continues the same ACP session.")
  expect(agentPrompt(TYPES[NEON])).toContain('Google Antigravity over ACP')
  expect(agentDescription(TYPES[SOL])).toContain('through Codex')
  expect(agentDescription(TYPES[ASTRA])).toContain("codex's own read-only shell")
  expect(agentDescription(TYPES[ASTRA])).not.toContain('edit tools')
})

// The test runtime has no file access ($.fs is unmocked, node:fs and text imports are refused), so agents/*.md drift is guarded at nix build time by scripts/hetero-agents-check.py (wired at nix/home/default.nix:154).

test('session.start routing context lists exactly the registered types', () => {
  const lines = [...routingContext().matchAll(/^- `hetero-subagents:([^`]+)`: (.+)$/gm)].map(match => ({ name: match[1], blurb: match[2] }))
  expect(lines.map(line => line.name)).toEqual(['codex:gpt-6.1-sol', 'codex:gpt-6-luna', 'codex:gpt-6.2-astra', 'agy:gemini-4-neon-high', 'codex:gpt-5.6-sol', 'agy:gemini-4-argon-high'])
  expect(lines).toEqual(Object.entries(TYPES).map(([name, type]) => ({ name, blurb: type.blurb })))
  expect(routingContext()).toContain("a workspace-write codex type gets its own shell, apply_patch and this session's read-only MCP tools; a read-only codex type gets a read-only shell")
})

// Regression: a subagent start overwrote the module-wide main-session flag, removing routing context from the still-running main session.
test('a subagent session start does not remove routing context from the main session', async ($, on) => {
  let sessionId = 'main-session'
  const seenSessionIds: string[] = []
  on('session.id', () => { seenSessionIds.push(sessionId); return { value: sessionId } })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('env.get', () => ({ value: '1' }))
  on('prompt.compose', (_$, e) => ({ sections: e.sections }))

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  sessionId = 'subagent-session'
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true, agentId: 'agent-1' })
  sessionId = 'main-session'
  const result = await $.prompt.compose({ model: 'claude-sonnet-4-5', promptModel: 'claude-sonnet-4-5', traits: [], sections: [], outputStyle: null, tools: [], surfaces: [] })

  expect({ text: result.sections.find(section => section.id === 'hetero-subagents:routing')?.text, seenSessionIds }).toEqual({
    text: routingContext(),
    seenSessionIds: ['main-session', 'main-session'],
  })
})

test('read-only ACP mode is selected from the modes advertised by agy', () => {
  expect(readOnlyMode({ availableModes: [{ id: 'accept-edits' }, { id: 'default' }, { id: 'plan' }] })).toEqual({
    modeIds: ['accept-edits', 'default', 'plan'],
    modeId: 'default',
  })
  expect(readOnlyMode({ availableModes: [{ id: 'accept-edits' }] })).toEqual({ modeIds: ['accept-edits'], modeId: undefined })
})

test('ACP developer instructions omit Codex-only relayed tools and apply_patch', () => {
  const preamble = preambleFor(TYPES[NEON])
  expect(preamble).toContain('Do file reads and searches with your own tools. No edits, shell, or Claude-side tools are available.')
  expect(preamble).not.toContain('apply_patch')
  expect(preamble).not.toContain('tools.<name>')
})

test('a read-only codex preamble omits apply_patch and a workspace-write one keeps it', () => {
  expect(preambleFor(TYPES[ASTRA])).not.toContain('apply_patch')
  expect(preambleFor(TYPES[SOL])).toContain('apply_patch')
})

test('read-only worker told to implement: only a workspace-write codex type gets the implementer role', async () => {
  const $ = { env: { get: async () => '/nohome' }, fs: { read: async () => { throw new Error('absent') } } } as any
  const build = (type: Parameters<typeof developerInstructions>[3]) => developerInstructions($, [], [], type, () => {})
  expect(await build(TYPES[NEON])).not.toContain('## Your role: implement')
  expect(await build(TYPES[ASTRA])).not.toContain('## Your role: implement')
  expect(await build(TYPES[SOL])).toContain('## Your role: implement')
})

test('session start discards both backend bridge states for the new session socket', () => {
  const bridges = {
    codex: { sock: '/old.sock', ready: Promise.resolve(), verified: Promise.resolve() },
    acp: { sock: '/old-acp.sock', ready: Promise.resolve(), verified: Promise.resolve() },
  }
  resetBridgeStates(bridges, '/new.sock')
  expect(bridges).toEqual({ codex: { sock: '/new.sock' }, acp: { sock: '' } })
})

test('ACP final text returns the last non-empty agent message after tool updates', () => {
  const session = { messages: [] as string[] }
  const context = { pending: new Map(), sessions: new Map([['session-1', session]]), write: () => {}, log: () => {} }
  const update = (value: Record<string, unknown>) => handleAcpLine(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-1', update: value } }), context)
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first answer' } })
  update({ sessionUpdate: 'tool_call', name: 'write_file', kind: 'edit', status: 'pending' })
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'last ' } })
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } })
  update({ sessionUpdate: 'tool_call_update', name: 'write_file', kind: 'edit', status: 'failed' })
  expect(finalAgentMessage(session.messages)).toBe('last answer')
})

test('ACP denial text names the denied tool, target, and writable roots when agy sends no message', () => {
  const session = { writableRoots: ['/repo', '/worktree'], tmpDir: '/tmp/session', messages: [] as string[], denials: [] as { name: string; target: string }[] }
  handleAcpLine(JSON.stringify({
    jsonrpc: '2.0',
    id: 'permission-denied',
    method: 'session/request_permission',
    params: {
      sessionId: 'session-denied',
      toolCall: { name: 'write_file', kind: 'edit', locations: [{ path: '/home/test/private.txt' }] },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    },
  }), {
    pending: new Map(),
    sessions: new Map([['session-denied', session]]),
    write: () => {},
    log: () => {},
  })
  expect(finalTurnText(session)).toBe('agy ended the turn after a denied write_file: /home/test/private.txt (outside the writable roots: /repo, /worktree).')
})

test('ACP lifecycle keeps cancellation, queued finals, and replacement-child requests isolated', async () => {
  const events: { final: { text: string; status: string; errors: string[] } }[] = []
  const queue = [{ final: { text: '', status: 'cancelled', errors: [] } }]
  const session = { key: 'agent', active: false, cancelRequested: false, nextPrompts: [] as string[] }
  await runAcpStep({ key: 'agent', prompt: 'own final' }, {
    open: async () => session,
    box: () => ({ queue }),
    prompt: async (_session: typeof session, text: string) => { queue.push({ final: { text, status: 'end_turn', errors: [] } }) },
  })
  expect(queue.shift()?.final).toMatchObject({ text: 'own final', status: 'end_turn' })

  const pendingInterrupts = new Set<string>()
  const sessions = new Map([['agent', session]])
  expect(interruptAcp({ key: 'agent' }, { sessions, inFlight: new Set(['agent']), pendingInterrupts })).toMatchObject({ interrupted: true, deferred: true })
  expect(beginAcpPrompt(session, pendingInterrupts, (_key: string, event: typeof events[number]) => events.push(event))).toBe(false)
  expect(events).toEqual([{ final: { text: '', status: 'cancelled', errors: [] } }])

  const rejected: string[] = []
  const childSession: { pending?: Map<number, { reject: () => void }> } = {}
  const oldChild = installChildPending(childSession)
  oldChild.pending.set(1, { reject: () => rejected.push('old') })
  const replacementChild = installChildPending(childSession)
  replacementChild.pending.set(2, { reject: () => rejected.push('replacement') })
  oldChild.handlers.exit(new Error('old child exited'))
  expect(rejected).toEqual(['old'])
  expect(replacementChild.pending.size).toBe(1)
})

test('a missing Codex recovery never falls through to Claude', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-recover-miss'
  let nextCalls = 0
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('session.cwd', async () => ({ value: '/repo' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: false })
    if (route === '/step') return json({ pending: true })
    if (route === '/wait') return json({ threadId: 'thread-rebuilt', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } })
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })
  on('turn.step', async function* (_$, e) {
    nextCalls++
    yield { kind: 'text' as const, index: 0, text: 'Claude fallback' }
    yield { kind: 'stop' as const, stopReason: 'end_turn' as const, usage: null }
    return { turnId: e.turnId, index: e.index, answer: 'Claude fallback', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })

  const stream = $.turn.step({ turnId: 'turn-recover', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
  let r = await stream.next()
  while (!r.done) r = await stream.next()
  expect(nextCalls).toBe(0)
  expect(r.value.answer).toBe('')
})

test('a failed Codex recovery ends the turn and asks the coordinator to resend', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-recover-throw'
  let nextCalls = 0
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'resume it' }] }]
  const rows: SessionMessage[] = [row('user', 'resume it')]

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    if (route === '/recover') return { deny: 'bridge unavailable' }
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })
  on('turn.step', async function* (_$, e) {
    nextCalls++
    yield { kind: 'stop' as const, stopReason: 'end_turn' as const, usage: null }
    return { turnId: e.turnId, index: e.index, answer: 'Claude fallback', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })

  const stream = $.turn.step({ turnId: 'turn-recover-throw', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
  let r = await stream.next()
  while (!r.done) r = await stream.next()
  expect(nextCalls).toBe(0)
  expect(r.value.answer).toBe('[hetero-subagents error] cannot reach the bridge to recover a-recover-throw: hetero-subagents: $.http.fetch: bridge unavailable; send the message again')
})

// Regression caught: the main-session cwd overrides the first writable root named in the brief, or the bridge spawn omits codex's auto-compaction limit.
test('a spawned codex agent is remembered by the bridge so a restart can recover it', async ($, on) => {
  const remembered: Record<string, unknown>[] = []
  const spawnArgv: string[][] = []
  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('process.run', async (_$, e) => ({ value: { exitCode: e.argv[0] === 'test' ? 0 : 128, stdout: '', stderr: '' } }))
  on('agent.spawn', async () => ({ agentId: 'spawned-codex', model: 'gpt-6-luna' }))
  on('process.spawn', async function* (_$, e) {
    spawnArgv.push(e.argv)
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    if (route === '/remember') {
      remembered.push(JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>)
      return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
    }
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  await $.agent.spawn({ prompt: 'Budget: 20 min\nwritable: /repoB, /other-worktree\nImplement the change\nDone when: the test passes', subagentType: 'hetero-subagents:codex:gpt-6-luna', cwd: '/repoA' } satisfies AgentSpawnArgs)
  expect(remembered).toEqual([{ key: 'spawned-codex', type: LUNA, cwd: '/repoB', writableRoots: ['/repoB', '/other-worktree'] }])
  // Regression caught: the hook stopped passing the auto-compaction limit to the bridge, so codex kept the engine's larger context window.
  expect(spawnArgv[0]?.[4]).toBe('150000')
})

// Regression caught: Claude Code auto-compacts a codex worker by calling Anthropic
// with the worker's OpenAI model id, killing the worker and its pending prompt.
test("a codex agent's auto-compaction never reaches the Claude compactor and keeps the pending prompt", async ($, on) => {
  let nextCalls = 0
  mock.clock(on)
  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('agent.spawn', async () => ({ agentId: 'spawned-codex', model: 'gpt-6.1-sol' }))
  on('agent.list', async () => ({ value: [{ id: 'claude-agent', type: 'general-purpose', status: 'running', description: '' }] }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async () => ({ value: { status: 200, ok: true, headers: {}, text: '{}' } }))
  on('session.compact', async () => {
    nextCalls++
    return { messages: [row('user', 'CLAUDE COMPACTOR')] }
  })

  await $.agent.spawn({ prompt: 'writable: /repo\nImplement it\nDone when: the test passes', subagentType: 'hetero-subagents:codex:gpt-6.1-sol', cwd: '/repo' } satisfies AgentSpawnArgs)
  const messages = [
    row('user', 'initial request'),
    row('assistant', 'first relayed answer'),
    row('user', 'intermediate prompt'),
    row('assistant', 'last relayed answer'),
    row('user', 'pending SendMessage prompt'),
  ]
  const owned = await $.session.compact({ trigger: 'auto', agentId: 'spawned-codex', messages } satisfies SessionCompactInput)
  if (!('messages' in owned)) throw new Error('codex compaction returned no messages')
  expect(owned.messages.map(message => message.text)).toEqual(['last relayed answer', 'pending SendMessage prompt'])
  expect(nextCalls).toBe(0)

  const missing = await $.session.compact({ trigger: 'auto', agentId: 'spawned-codex' } satisfies SessionCompactInput)
  if (!('skip' in missing)) throw new Error('codex compaction without messages did not skip')
  expect(missing.skip).toBe('codex agent compaction needs messages')
  expect(nextCalls).toBe(0)

  const foreign = await $.session.compact({ trigger: 'auto', agentId: 'claude-agent', messages } satisfies SessionCompactInput) as SessionCompactResult
  if (!('messages' in foreign)) throw new Error('Claude compaction returned no messages')
  expect(foreign.messages.map(message => message.text)).toEqual(['CLAUDE COMPACTOR'])
  expect(nextCalls).toBe(1)
})

// Regression: a Codex worker starts without a brief-declared writable directory and inherits the wrong session root.
test('a codex spawn without a writable line is denied with the brief fix', async ($, on) => {
  let spawnCalls = 0
  on('agent.spawn', async () => { spawnCalls++; return { agentId: 'must-not-spawn', model: 'gpt-6-luna' } })

  const result = await $.agent.spawn({ prompt: 'Budget: 20 min\nImplement the change', subagentType: 'hetero-subagents:codex:gpt-6-luna', cwd: '/repo' } satisfies AgentSpawnArgs)

  expect(result.deny).toContain('missing the required writable: line')
  expect(result.deny).toContain('add a line `writable: /abs/repo, /abs/other-worktree` to the brief naming every directory the worker must write')
  expect(spawnCalls).toBe(0)
})

// Regression: in T3 Code a hetero type spawned into a session that cannot run it, while T3's delegate_task could.
test('in T3 Code a hetero spawn is denied and points at delegate_task', async ($, on) => {
  mock.env(on, { HOME: '/home/test', CLAUDE_CODE_ENTRYPOINT: 't3-code' })
  let spawnCalls = 0
  on('agent.spawn', async () => { spawnCalls++; return { agentId: 'must-not-spawn', model: 'gpt-6.2-astra' } })

  const result = await $.agent.spawn({ prompt: 'Review the implementation.', subagentType: 'hetero-subagents:codex:gpt-6.2-astra', cwd: '/repo' } satisfies AgentSpawnArgs)

  expect(result.deny).toContain('delegate_task')
  expect(spawnCalls).toBe(0)
})

// Regression: a read-only reviewer was forced to claim write access and a code-writing finish line before it could inspect the workspace.
test('a read-only codex spawn needs neither writable nor Done when and defaults its root to the workspace', async ($, on) => {
  const remembered: Record<string, unknown>[] = []
  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('process.run', async (_$, e) => ({ value: { exitCode: 0, stdout: e.argv[0] === 'git' ? '/repo\n' : '', stderr: '' } }))
  on('agent.spawn', async () => ({ agentId: 'read-only-reviewer', model: 'gpt-6.2-astra' }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    if (new URL(e.url).pathname === '/remember') remembered.push(JSON.parse(e.init?.body ?? '{}'))
    return { value: { status: 200, ok: true, headers: {}, text: '{}' } }
  })

  const result = await $.agent.spawn({ prompt: 'Review the implementation.', subagentType: 'hetero-subagents:codex:gpt-6.2-astra', cwd: '/repo/pkg' } satisfies AgentSpawnArgs)

  expect(result.agentId).toBe('read-only-reviewer')
  expect(remembered).toEqual([{ key: 'read-only-reviewer', type: ASTRA, cwd: '/repo', writableRoots: ['/repo'] }])
})

// Regression: relative and missing directory paths silently pass the writable-root gate.
test('a codex spawn rejects relative and nonexistent writable paths by name', async ($, on) => {
  let spawnCalls = 0
  on('process.run', async (_$, e) => ({ value: { exitCode: e.argv[0] === 'test' ? 1 : 128, stdout: '', stderr: '' } }))
  on('agent.spawn', async () => { spawnCalls++; return { agentId: 'must-not-spawn', model: 'gpt-6-luna' } })

  const relative = await $.agent.spawn({ prompt: 'Budget: 20 min\nwritable: relative/repo\nImplement the change', subagentType: 'hetero-subagents:codex:gpt-6-luna', cwd: '/repo' } satisfies AgentSpawnArgs)
  const missing = await $.agent.spawn({ prompt: 'Budget: 20 min\nwritable: /missing/worktree\nImplement the change', subagentType: 'hetero-subagents:codex:gpt-6-luna', cwd: '/repo' } satisfies AgentSpawnArgs)

  expect(relative.deny).toContain('relative/repo')
  expect(relative.deny).toContain('must be absolute')
  expect(missing.deny).toContain('/missing/worktree')
  expect(missing.deny).toContain('existing directories')
  expect(spawnCalls).toBe(0)
})

// Regression: sol and luna resolve to each other's model id, or a step for a
// codex model is not recognized as one and goes to Claude.
test('typeForModel maps each Codex model back to its own type', async () => {
  expect(TYPES[LUNA].model).toBe('gpt-6-luna')
  expect(TYPES[SOL].model).toBe('gpt-6.1-sol')
  expect(typeForModel('gpt-6-luna')).toBe(LUNA)
  expect(typeForModel('gpt-6.1-sol')).toBe(SOL)
  expect(typeForModel('claude-opus-5-5')).toBeUndefined()
})

// Regression: a relayed Skill call hands codex only "Launching skill: x" and
// drops the skill body Claude Code appends after the tool_result, or a failed
// tool reads to codex as a success.
test('toolResultFor returns the matching tool_result plus trailing text, reminders stripped', async () => {
  const api: ApiMessage[] = [
    { role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'task' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_codex_c1', name: 'Skill', input: { skill: 's' } }] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'toolu_codex_c1', content: 'Launching skill: s\n\n<system-reminder>noise</system-reminder>' },
      { type: 'text', text: 'SKILL BODY' },
    ] },
  ]
  expect(toolResultFor(api, 'toolu_codex_c1')).toEqual({ contentItems: [{ type: 'inputText', text: 'Launching skill: s' }, { type: 'inputText', text: 'SKILL BODY' }], success: true })
  expect(toolResultFor(api, 'toolu_other')).toBeUndefined()
  const failedApi: ApiMessage[] = [
    ...api.slice(0, 2),
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_codex_c1', content: 'Launching skill: s', is_error: true }, { type: 'text', text: 'SKILL BODY' }] },
  ]
  expect(toolResultFor(failedApi, 'toolu_codex_c1')?.success).toBe(false)
})

// Regression: the spawn prompt is sent twice (once inside the inherited
// context, once as the turn), or the instructions file never reaches codex.
test('inheritedContext keeps every first-message block except the trailing prompt', async () => {
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'instructions' }, { type: 'text', text: 'skills' }, { type: 'text', text: 'the task' }] }]
  expect(inheritedContext(api)).toBe('instructions\n\nskills')
})

// Regression: codex gets a Read/Bash relay that duplicates its own tools, or
// an MCP tool is offered with no schema codex accepts.
test('relaySet offers MCP tools and the built-ins codex lacks, nothing else', async () => {
  const set = relaySet([
    { name: 'Read', description: 'r', mcp: false },
    { name: 'Agent', description: 'a', mcp: false },
    { name: 'Skill', description: 's', mcp: false },
    { name: 'mcp__x__get_thing', description: '', mcp: true },
  ])
  expect(set.tools.map(t => t.name)).toEqual(['Skill', 'claude_mcp__x__get_thing'])
  expect(set.tools[1]?.inputSchema).toEqual({ type: 'object', additionalProperties: true })
  expect(set.claudeName.get('claude_mcp__x__get_thing')).toBe('mcp__x__get_thing')
})

test('relaySet excludes mutating MCP tools but keeps read-only tools', async () => {
  const keep = ['get_settings', 'list_updates', 'weave_get_model_run_output', 'slack_read_channel', 'search_issues', 'calendar_get_availability', 'calendar_preview_event', 'calendar_list_events', 'whoami']
  const drop = ['slack_send_message', 'slack_send_message_draft', 'slack_schedule_message', 'start_break', 'unban_account', 'use_figma', 'withdraw_account', 'calendar_save_people_group', 'calendar_google_retry', 'batch', 'check_in']
  const set = relaySet([
    ...keep.map(name => ({ name: `mcp__x__${name}`, description: '', mcp: true })),
    ...drop.map(name => ({ name: `mcp__x__${name}`, description: '', mcp: true })),
  ])
  expect(set.tools.map(t => t.name)).toEqual(keep.map(name => codexName(`mcp__x__${name}`)))
  expect(Object.values(set.mcp)).toEqual(keep.map(name => `mcp__x__${name}`))
})

// Regression: a codex worker whose sandbox blocks a command had no way to escalate it, because the
// read-only filter dropped the request mod's tool; the exception must not widen to other mutating tools.
test('relaySet relays raise_approval_request by name and still drops other mutating MCP tools', async () => {
  const set = relaySet([
    { name: 'mcp__request__raise_approval_request', description: '', mcp: true },
    { name: 'mcp__other__raise_approval_request', description: '', mcp: true },
    { name: 'mcp__x__slack_send_message', description: '', mcp: true },
  ])
  expect(Object.values(set.mcp)).toEqual(['mcp__request__raise_approval_request'])
})

// Regression: codex rejects thread/start ("dynamic tool name is reserved:
// mcp__…", or a name past the Responses API's 64 characters), so every codex
// agent in a session with MCP servers fails before its first turn.
test('codexName avoids the reserved mcp__ prefix and stays within 64 valid characters', async () => {
  expect(codexName('Skill')).toBe('Skill')
  expect(codexName('mcp__stub__secret')).toBe('claude_mcp__stub__secret')
  const long = codexName(`mcp__claude_ai_Atlassian__${'x'.repeat(60)}`)
  expect(long.length).toBeLessThanOrEqual(64)
  expect(/^[A-Za-z0-9_-]+$/.test(long)).toBe(true)
  expect(long).not.toBe(codexName(`mcp__claude_ai_Atlassian__${'x'.repeat(61)}`))
})

// Regression: an MCP tool whose codex name is hashed (past 64 characters)
// does not map back to its Claude name, so the bridge never finds its
// harvested schema and codex gets an open object for it.
test('relaySet maps every MCP codex name, hashed ones included, back to the Claude name', async () => {
  const long = `mcp__claude_ai_Atlassian__get_${'x'.repeat(60)}`
  const set = relaySet([{ name: long, description: '', mcp: true }, { name: 'mcp__stub__get_secret', description: '', mcp: true }, { name: 'Skill', description: '', mcp: false }])
  expect(set.mcp).toEqual({ [codexName(long)]: long, claude_mcp__stub__get_secret: 'mcp__stub__get_secret' })
})

// Regression: a long codex turn trips $.http.fetch's 30 s deadline and the
// mod reads it as a dead bridge, starting a second bridge that runs the same
// prompt again while the first one's codex is still working.
test('unreachable restarts the bridge only when nothing listens on the socket', async () => {
  const sock = 'http://codex-bridge/step over /x.sock'
  expect(unreachable(new Error(`$.http.fetch(${sock}) failed: FailedToOpenSocket: Was there a typo in the url or port?`))).toBe(true)
  expect(unreachable(new Error(`$.http.fetch(${sock}) failed: ECONNREFUSED: connect ECONNREFUSED /x.sock`))).toBe(true)
  expect(unreachable(new Error(`$.http.fetch(${sock}) aborted: no complete answer within 30000ms`))).toBe(false)
})

// Regression: $.http.fetch aborts a long /wait after 30 s, so a queued bridge
// event must be recovered by another /wait instead of ending the agent turn.
test('settle retries a transient /wait failure without re-running /step', async () => {
  const waits = { count: 0 }
  const retries: unknown[] = []
  const pendingReply = { pending: true } satisfies Parameters<typeof settlePending>[0]
  const reply = await settlePending(
    pendingReply,
    async () => {
      waits.count++
      if (waits.count === 1) throw new Error('aborted: no complete answer within 30000ms')
      return { threadId: 'thread', resumed: false, bridgePid: 0, codexPid: 0, final: { text: 'done', errors: [] } }
    },
    error => retries.push(error),
    async () => {},
  )
  expect(waits.count).toBe(2)
  expect(retries).toHaveLength(1)
  expect('final' in reply ? reply.final.text : undefined).toBe('done')
})

// Regression: a bridge that exits before its ready line used to leave every Codex step awaiting forever.
test('bridgeReady rejects an early bridge exit with stderr', async (_$, on) => {
  async function* exited() {
    yield { stream: 'stderr', text: 'codex: command not found\n' }
  }
  await expect(bridgeReady(exited(), timerOn(mock.clock(on)))).rejects.toThrow('codex bridge exited before ready; exit code=unknown; stderr tail: codex: command not found')
})

// Regression: a bridge that stays alive but never prints its ready line leaves
// every Codex step awaiting forever instead of failing with the startup timeout.
test('bridgeReady rejects a silent bridge once the startup timeout passes', async (_$, on) => {
  const clock = mock.clock(on)
  async function* silent() {
    yield { stream: 'stderr', text: 'still booting\n' }
    await new Promise<never>(() => {})
  }
  let outcome = 'pending'
  void bridgeReady(silent(), timerOn(clock)).then(() => { outcome = 'ready' }, (err: unknown) => { outcome = String(err) })
  await clock.advance(14_999)
  expect(outcome).toBe('pending')
  await clock.advance(1)
  expect(outcome).toBe('Error: codex bridge startup timed out after 15000ms; exit code=unknown; stderr tail: still booting\n')
})

// Regression: repeated 30-second /wait aborts used to recurse without a bound and never return an error.
test('settle gives up after bounded aborted /wait retries', async () => {
  let waits = 0
  let healthChecks = 0
  await expect(settlePending(
    { pending: true },
    async () => { waits++; throw new Error('aborted: no complete answer within 30000ms') },
    () => {},
    async () => { healthChecks++ },
  )).rejects.toThrow('bridge /wait gave up after 3 retries')
  expect(waits).toBe(4)
  expect(healthChecks).toBe(3)
})

// Regression: a bridge error must end the turn instead of making /wait spin
// forever after the bridge has already dequeued the failure.
test('settle rejects a bridge error after one /wait call', async () => {
  const error = new Error('bridge: thread t already has a running turn')
  let waits = 0
  let caught: unknown
  try {
    await settlePending({ pending: true }, async () => {
      waits++
      throw error
    }, () => {})
  } catch (err) {
    caught = err
  }
  expect(waits).toBe(1)
  expect(caught).toBe(error)
})

// Regression: a user-rejected dynamic tool call used to reach Codex with an
// empty result, leaving the held server request blocked until the watchdog.
test('user-rejected tool results name the rejection and fail the held call', async () => {
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_codex_c1', is_error: true, toolDenialKind: 'user-rejected' }] }]
  expect(toolResultFor(api, 'toolu_codex_c1')).toEqual({
    contentItems: [{ type: 'inputText', text: 'user rejected this tool call' }],
    success: false,
  })
})

// Regression: codex thinks past the harness's 600 s stall watchdog without a
// tool call, the turn yields nothing meanwhile, and the agent is killed as
// "Agent stalled: no progress"; or the keepalive outlives an interrupt.
test('keepalive yields empty thinking chunks while a slow step is pending, then its reply', async (_$, on) => {
  const clock = mock.clock(on)
  const after = timerOn(clock)
  const slow = clock.sleep(95_000).then(() => 'reply')
  let beats = 0
  const chunks: unknown[] = []
  const drain = async (gen: AsyncGenerator<unknown, string>) => {
    let r = await gen.next()
    while (!r.done) { chunks.push(r.value); r = await gen.next() }
    return r.value
  }
  const done = drain(keepalive(slow, new AbortController().signal, () => { beats++ }, after))
  await clock.advance(95_000)
  expect(await done).toBe('reply')
  expect(chunks).toEqual([0, 1, 2].map(() => ({ kind: 'thinking', index: 0, text: '' })))
  expect(beats).toBe(3)

  const stopped = new AbortController()
  const hung = drain(keepalive(new Promise<string>(() => {}), stopped.signal, () => {}, after))
  await clock.advance(31_000)
  stopped.abort()
  expect(await hung.then(() => 'completed', err => String(err))).toBe('Error: interrupted')
})

// Regression: the main session's Bash `cd` into a subdirectory moved
// $.session.cwd(), and every later codex worker could write only there.
test('a worker spawned after the session cd\'d into a subdirectory still gets the repo root as its writable root', async () => {
  const asked: (string | undefined)[] = []
  const git: Parameters<typeof workspaceRoot>[0] = async (argv, init) => {
    asked.push(init?.cwd)
    const inRepo = argv.join(' ') === 'git rev-parse --show-toplevel' && init?.cwd?.startsWith('/repo')
    return { exitCode: inRepo ? 0 : 128, stdout: inRepo ? '/repo\n' : '', stderr: inRepo ? '' : 'fatal: not a git repository', isStdoutTruncated: false, isStderrTruncated: false }
  }
  expect(await workspaceRoot(git, '/repo/nix/home/configs/claude/mods/clm/hooks')).toBe('/repo')
  expect(asked).toEqual(['/repo/nix/home/configs/claude/mods/clm/hooks'])
  expect(await workspaceRoot(git, '/scratch/outside')).toBe('/scratch/outside')
  expect(await workspaceRoot(async () => { throw new Error('git: not found') }, '/scratch/outside')).toBe('/scratch/outside')
})

test('an unmapped Codex tool call is answered with a failed toolResult', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-unmapped-tool'
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const steps: Record<string, unknown>[] = []
  const replies: unknown[] = [
    { threadId: 'thread-unmapped', resumed: false, bridgePid: 1, codexPid: 2, toolCall: { callId: 'unknown-call', tool: 'claude_mcp__x__secret', arguments: {} } },
    { threadId: 'thread-unmapped', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } },
  ]

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') { steps.push(JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>); return json({ pending: true }) }
    if (route === '/wait') return json(replies[steps.length - 1])
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  const stream = $.turn.step({ turnId: 'turn-unmapped', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
  let r = await stream.next()
  while (!r.done) r = await stream.next()
  expect(steps).toHaveLength(2)
  expect(steps[1]?.toolResult).toEqual({ callId: 'unknown-call', contentItems: [{ type: 'inputText', text: 'tool not relayed: claude_mcp__x__secret' }], success: false })
  expect(r.value.toolUses.map(t => t.name)).toEqual(['SubagentHandback'])
})

// Regression: codex workers reported ~300 tokens to Claude because bridge usage was discarded.
test('a codex step reports the bridge usage on its stop chunk and result', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-usage'
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const usage = { input_tokens: 260, output_tokens: 80, cache_read_input_tokens: 900, cache_creation_input_tokens: 40, model: 'gpt-6-luna' }

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') return json({ pending: true })
    if (route === '/wait') return json({
      threadId: 'thread-usage', model: 'gpt-6-luna', resumed: false, bridgePid: 1, codexPid: 2,
      usage: { inputTokens: 1200, cachedInputTokens: 900, cacheWriteInputTokens: 40, outputTokens: 80, reasoningOutputTokens: 50, totalTokens: 1280 },
      final: { text: 'done', status: 'completed', errors: [] },
    })
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  const stream = $.turn.step({ turnId: 'turn-usage', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
  const chunks: unknown[] = []
  let r = await stream.next()
  while (!r.done) { chunks.push(r.value); r = await stream.next() }
  expect(chunks.at(-1)).toEqual({ kind: 'stop', stopReason: 'tool_use', usage })
  expect(r.value.usage).toEqual(usage)
})

// Regression: subagent_tokens multiplied the context size by every hidden retry.
test('a codex step that loops over an unrelayed tool reports the latest usage, not a sum', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-unrelayed-usage'
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const steps: Record<string, unknown>[] = []
  const usage = { input_tokens: 260, output_tokens: 80, cache_read_input_tokens: 900, cache_creation_input_tokens: 40, model: 'gpt-6-luna' }
  const replies: unknown[] = [
    {
      threadId: 'thread-unrelayed-usage', model: 'gpt-6-luna', resumed: false, bridgePid: 1, codexPid: 2,
      usage: { inputTokens: 500, cachedInputTokens: 100, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0, totalTokens: 520 },
      toolCall: { callId: 'c1', tool: 'not_relayed', arguments: {} },
    },
    {
      threadId: 'thread-unrelayed-usage', model: 'gpt-6-luna', resumed: false, bridgePid: 1, codexPid: 2,
      usage: { inputTokens: 1200, cachedInputTokens: 900, cacheWriteInputTokens: 40, outputTokens: 80, reasoningOutputTokens: 50, totalTokens: 1280 },
      final: { text: 'done', status: 'completed', errors: [] },
    },
  ]

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') { steps.push(JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>); return json({ pending: true }) }
    if (route === '/wait') return json(replies[steps.length - 1])
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  const stream = $.turn.step({ turnId: 'turn-unrelayed-usage', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
  const chunks: unknown[] = []
  let r = await stream.next()
  while (!r.done) { chunks.push(r.value); r = await stream.next() }
  expect(steps[1]?.toolResult).toEqual({ callId: 'c1', contentItems: [{ type: 'inputText', text: 'tool not relayed: not_relayed' }], success: false })
  expect(chunks.at(-1)).toEqual({ kind: 'stop', stopReason: 'tool_use', usage })
  expect(r.value.usage).toEqual(usage)
})

// Incident: a codex worker ended its run with SubagentHandback, the harness
// ran no further step, and the mod kept that handback pending in memory. The
// next SendMessage (a 13-item review, ~4 KB) was answered "(report delivered
// through SubagentHandback)" in 0.6 s without ever reaching codex.
test('a resumed worker receives a long multi-line message and runs a new turn instead of returning the previous completion', async ($, on) => {
  mock.clock(on)
  const agentId = 'a8a97bfadb6fe4d4b'
  const review = Array.from({ length: 13 }, (_, i) =>
    `${i + 1}. \`hooks/fold.ts:${10 * i + 3}\` drops the "pending" row when \`ledger.flush()\` races;\n   fix: guard with \`if (!row) return\` and add a test.\n  ${'context '.repeat(20).trim()}`).join('\n')
  expect(review.length).toBeGreaterThan(3000)

  let api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  let rows: SessionMessage[] = [row('user', 'implement it')]
  const steps: Record<string, unknown>[] = []
  const finals = ['first report', 'review applied']

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const body = JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') { steps.push(body); return json({ pending: true }) }
    if (route === '/wait') return json({ threadId: 'thread-1', resumed: false, bridgePid: 1, codexPid: 2, final: { text: finals[steps.length - 1], status: 'completed', errors: [] } })
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  const runStep = async (turnId: string) => {
    const stream = $.turn.step({ turnId, index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
    let r = await stream.next()
    while (!r.done) r = await stream.next()
    return r.value
  }

  const first = await runStep('turn-1')
  expect(first.toolUses.map(t => t.name)).toEqual(['SubagentHandback'])
  const handbackId = `toolu_codex_handback_thread-1_turn-1_0`
  // The harness runs the handback tool, ends the run with no further step, then the SendMessage arrives.
  api = [
    ...api,
    { role: 'assistant', content: [{ type: 'tool_use', id: handbackId, name: 'SubagentHandback', input: { message: 'first report' } }] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: handbackId, content: '{"success":true,"message":"Report delivered to your caller."}' },
      { type: 'text', text: `The coordinator sent a message while you were working:\n${review}` },
    ] },
  ]
  rows = [
    ...rows,
    row('assistant', '', { toolUses: [{ tool_use_id: handbackId, tool: 'SubagentHandback', input: { message: 'first report' } }] }),
    row('user', '', { toolResults: [{ tool_use_id: handbackId, text: 'Report delivered to your caller.', isError: false }] }),
    row('user', `The coordinator sent a message while you were working:\n${review}`),
  ]

  const resumed = await runStep('turn-2')
  expect(resumed.answer).toBe('')
  expect(steps).toHaveLength(2)
  expect(steps[1]?.prompt).toBe(`The coordinator sent a message while you were working:\n${review}`)
  expect(steps[1]?.toolResult).toBeUndefined()
  expect(resumed.toolUses.map(t => t.name)).toEqual(['SubagentHandback'])
  expect(String((resumed.toolUses[0]?.input as { message?: unknown }).message)).toStartWith('review applied')
})

// Regression: a SendMessage assigns a worker a new worktree, but the next
// bridge step keeps the writable roots from the original brief.
test('a SendMessage carrying a new writable: line updates the roots sent to the bridge', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-new-roots'
  let api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  let rows: SessionMessage[] = [row('user', 'implement it')]
  const steps: Record<string, unknown>[] = []

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const body = JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>
    const json = (value: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(value) } })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo', writableRoots: ['/repo'], threadId: 'thread-1' })
    if (route === '/step') { steps.push(body); return json({ pending: true }) }
    if (route === '/wait') return json({ threadId: 'thread-1', resumed: true, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } })
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  const runStep = async (turnId: string) => {
    const stream = $.turn.step({ turnId, index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
    let result = await stream.next()
    while (!result.done) result = await stream.next()
    return result.value
  }

  const first = await runStep('turn-roots-1')
  const handbackId = `toolu_codex_handback_thread-1_turn-roots-1_0`
  api = [
    ...api,
    { role: 'assistant', content: [{ type: 'tool_use', id: handbackId, name: 'SubagentHandback', input: { message: 'done' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: handbackId, content: '{"success":true}' }, { type: 'text', text: 'writable: /repo-next, /scratch\nContinue there' }] },
  ]
  rows = [...rows, row('assistant', '', { toolUses: first.toolUses }), row('user', 'writable: /repo-next, /scratch\nContinue there')]

  const second = await runStep('turn-roots-2')
  expect(steps[1]).toMatchObject({ cwd: '/repo', writableRoots: ['/repo-next', '/scratch'] })

  const secondHandbackId = `toolu_codex_handback_thread-1_turn-roots-2_0`
  api = [
    ...api,
    { role: 'assistant', content: [{ type: 'tool_use', id: secondHandbackId, name: 'SubagentHandback', input: { message: 'done' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: secondHandbackId, content: '{"success":true}' }, { type: 'text', text: 'writable: relative/repo\nContinue there' }] },
  ]
  rows = [...rows, row('assistant', '', { toolUses: second.toolUses }), row('user', 'writable: relative/repo\nContinue there')]
  const invalid = await runStep('turn-roots-3')
  expect(invalid.answer).toContain('writable paths must be absolute; offending path(s): `relative/repo`')
  expect(steps).toHaveLength(2)
})

// Incident class: a SendMessage that reached a worker while one of its relayed
// tools ran rides in the same user message as that tool's result; the step
// handed codex the text as part of the tool output, never as the coordinator's.
test('a coordinator message that arrives with a relayed tool result still reaches codex as the next prompt', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-coordinated'
  const note = 'Stop editing `fold.ts`;\nreview item 4 is withdrawn.\nKeep "ledger.ts" as is.'
  const delivered = `The coordinator sent a message while you were working:\n${note}`
  let api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const steps: Record<string, unknown>[] = []
  const replies: unknown[] = [
    { threadId: 'thread-2', resumed: false, bridgePid: 1, codexPid: 2, toolCall: { callId: 'c1', tool: 'WebFetch', arguments: { url: 'https://example.com', prompt: 'p' } } },
    { threadId: 'thread-2', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } },
  ]

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [{ name: 'WebFetch', description: 'fetch', mcp: false }] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('session.receive', async (_$, e) => ({ text: e.text }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') { steps.push(JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>); return json({ pending: true }) }
    if (route === '/wait') return json(replies[steps.length - 1])
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })
  const runStep = async (turnId: string, index: number) => {
    const stream = $.turn.step({ turnId, index, model: 'gpt-6-luna', messageCount: api.length, agentId })
    let r = await stream.next()
    while (!r.done) r = await stream.next()
    return r.value
  }

  const first = await runStep('turn-1', 0)
  expect(first.toolUses.map(t => t.name)).toEqual(['WebFetch'])
  await $.session.receive({ origin: { kind: 'coordinator' }, text: note, agentId })
  api = [
    ...api,
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_codex_c1', name: 'WebFetch', input: { url: 'https://example.com', prompt: 'p' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_codex_c1', content: 'page text' }, { type: 'text', text: delivered }] },
  ]
  await runStep('turn-1', 1)

  expect(steps).toHaveLength(2)
  expect(steps[1]?.toolResult).toEqual({ callId: 'c1', contentItems: [{ type: 'inputText', text: 'page text' }], success: true })
  expect(steps[1]?.prompt).toBe(delivered)
})

// Incident class: a bridge outlives a module reload, so the reloaded mod kept
// stepping through a bridge whose run() predates `prompt` beside `toolResult`,
// and the coordinator text that step carried was discarded without an error.
test('a bridge started from older bridge code is replaced before the next step instead of silently dropping the new prompt field', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-stale-bridge'
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const spawns: string[][] = []
  const log: string[] = []

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('agent.list', async () => ({ value: [] }))
  on('fs.read', async () => ({ value: 'export const bridge = "current"\n' }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* (_$, e) {
    spawns.push([...e.argv])
    log.push('spawn')
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    log.push(route)
    // The first bridge runs code from before /health reported a fingerprint.
    if (route === '/health') return json(spawns.length === 1 ? { bridgePid: 1, threads: [] } : { bridgePid: 3, threads: [], busy: [], fingerprint: spawns.at(-1)?.[3] })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') return json({ pending: true })
    if (route === '/wait') return json({ threadId: 'thread-3', resumed: false, bridgePid: 3, codexPid: 4, final: { text: 'done', status: 'completed', errors: [] } })
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  const stream = $.turn.step({ turnId: 'turn-1', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
  let r = await stream.next()
  while (!r.done) r = await stream.next()

  expect(spawns).toHaveLength(2)
  expect(spawns[1]?.[3]).toMatch(/^[0-9a-f]{8,}$/)
  expect(log.indexOf('/step')).toBeGreaterThan(log.lastIndexOf('spawn'))
})

// Incident class: the /wait retry probed /health with a POST the bridge does
// not route, so every dropped long-poll ended the step although the bridge was fine.
test('a transient /wait failure recovers when the bridge is healthy instead of failing the step', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-wait-retry'
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  let waits = 0

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const method = e.init?.method ?? 'GET'
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    // The bridge routes /health for GET only, as codex-bridge.mjs does.
    if (route === '/health' && method === 'GET') return json({ bridgePid: 1, threads: [], busy: [], fingerprint: 'unused' })
    if (route === '/recover') return json({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') return json({ pending: true })
    if (route === '/wait') {
      if (++waits === 1) return { deny: 'fetch failed: aborted: no complete answer' }
      return json({ threadId: 'thread-4', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'recovered answer', status: 'completed', errors: [] } })
    }
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${method} ${route}` } }
  })

  const stream = $.turn.step({ turnId: 'turn-1', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId })
  let r = await stream.next()
  while (!r.done) r = await stream.next()

  expect(waits).toBe(2)
  expect(r.value.answer).toBe('')
  expect((r.value.toolUses[0]?.input as { message?: string } | undefined)?.message).toStartWith('recovered answer')
})

// Incident: a background codex worker's first step raced agent.spawn's async
// tail, /recover answered found:false, and the step fell through to a Claude
// request for the luna model (then gpt-5.6-luna), which died with 404 model_not_found.
test('a step for a codex model is never sent to Claude, even for an agent spawn has not registered', async ($, on) => {
  mock.clock(on)
  const agentId = 'a-unregistered'
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const steps: Record<string, unknown>[] = []
  let claudeSteps = 0

  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('session.cwd', async () => ({ value: '/repo/sub' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '/repo\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const body = JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: false })
    if (route === '/step') { steps.push(body); return json({ threadId: 'thread-5', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } }) }
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })
  // Beneath the plugin stands the engine: reaching this is the Claude request that 404s.
  on('turn.step', async function* (_$, e) {
    claudeSteps++
    yield { kind: 'stop' as const, stopReason: 'end_turn' as const, usage: null }
    return { turnId: e.turnId, index: e.index, answer: 'claude', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })

  const stream = $.turn.step({ turnId: 'turn-1', index: 0, model: 'gpt-6.1-sol', messageCount: api.length, agentId })
  let r = await stream.next()
  while (!r.done) r = await stream.next()

  expect(claudeSteps).toBe(0)
  expect(steps).toHaveLength(1)
  expect(steps[0]).toMatchObject({ key: agentId, agentType: SOL, model: 'gpt-6.1-sol', cwd: '/repo' })
})

// Incident: a luna worker's first step ended with Anthropic's 404 for the
// codex model. A turn.step hook that throws is skipped and the step runs on
// beneath it, which is the Claude request; the hook's .catch must end it.
type HttpFetchResult = { value: HttpResponse }
type On = Parameters<Extract<Parameters<typeof test>[1], (...a: never[]) => unknown>>[1]
const codexStepHarness = (on: On, fetch: (route: string, body: string) => HttpFetchResult | Promise<HttpFetchResult>, startDelay?: () => Promise<void>) => {
  const api: ApiMessage[] = [{ role: 'user', content: [{ type: 'text', text: 'ctx' }, { type: 'text', text: 'implement it' }] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const claude = { steps: 0 }
  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('session.cwd', async () => ({ value: '/repo' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  on('process.run', async () => ({ value: { exitCode: 0, stdout: '/repo\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('process.spawn', async function* () {
    await startDelay?.()
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => await fetch(new URL(e.url).pathname, e.init?.body ?? '{}'))
  on('turn.step', async function* (_$, e) {
    claude.steps++
    yield { kind: 'stop' as const, stopReason: 'end_turn' as const, usage: null }
    return { turnId: e.turnId, index: e.index, answer: 'claude', toolUses: [], stopReason: 'end_turn' as const, usage: null }
  })
  return { api, claude }
}
const reply = (body: unknown, status = 200) => ({ value: { status, ok: status < 400, headers: {}, text: JSON.stringify(body) } })
const drainStep = async (stream: AsyncGenerator<unknown, { answer: string }>) => {
  const chunks: unknown[] = []
  let r = await stream.next()
  while (!r.done) { chunks.push(r.value); r = await stream.next() }
  return { chunks, result: r.value }
}

// Regression: old persisted agent records without writableRoots lose their cwd root on recovery.
test('a recovered codex agent without roots falls back to its cwd', async ($, on) => {
  const steps: Record<string, unknown>[] = []
  const { api, claude } = codexStepHarness(on, (route, body) => {
    if (route === '/recover') return reply({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') {
      steps.push(JSON.parse(body) as Record<string, unknown>)
      return reply({ threadId: 'thread-legacy', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } })
    }
    return reply({ error: `no route ${route}` }, 404)
  })

  await drainStep($.turn.step({ turnId: 'turn-legacy-recovery', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId: 'a-legacy' }))

  expect(steps[0]).toMatchObject({ cwd: '/repo', writableRoots: ['/repo'] })
  expect(claude.steps).toBe(0)
})

// Regression: a recovered thread resumes in the first writable root from its persisted brief.
test('a recovered codex agent uses its first writable root as cwd', async ($, on) => {
  const steps: Record<string, unknown>[] = []
  const { api, claude } = codexStepHarness(on, (route, body) => {
    if (route === '/recover') return reply({ found: true, type: LUNA, cwd: '/repoA', writableRoots: ['/repoB', '/repoC'] })
    if (route === '/step') {
      steps.push(JSON.parse(body) as Record<string, unknown>)
      return reply({ threadId: 'thread-roots', resumed: true, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } })
    }
    return reply({ error: `no route ${route}` }, 404)
  })

  await drainStep($.turn.step({ turnId: 'turn-roots-recovery', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId: 'a-roots' }))

  expect(steps[0]).toMatchObject({ cwd: '/repoB', writableRoots: ['/repoB', '/repoC'] })
  expect(claude.steps).toBe(0)
})

test('a codex step whose hook throws ends with an error turn and never reaches Claude', async ($, on) => {
  mock.clock(on)
  const { api, claude } = codexStepHarness(on, route => {
    if (route === '/recover') return reply({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') return reply({ error: 'codex app-server exited' }, 500)
    return reply({ error: `no route ${route}` }, 404)
  })

  const { chunks, result } = await drainStep($.turn.step({ turnId: 'turn-throw', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId: 'a-throw' }))

  expect(claude.steps).toBe(0)
  expect(result.answer).toStartWith('[hetero-subagents error] step hook throw: bridge POST /step 500')
  expect(result.answer).toEndWith('; send the message again')
  expect(chunks[0]).toMatchObject({ kind: 'text', index: 0 })
})

// The failed hook's chunks stay in the response, so an error written at
// block 0 after a keepalive beat would collide with that thinking block.
test('a codex step that fails after a keepalive beat writes its error past the thinking block', async ($, on) => {
  const clock = mock.clock(on)
  const { promise: atWait, resolve: reachedWait } = Promise.withResolvers<void>()
  const { promise: gate, resolve: failWait } = Promise.withResolvers<void>()
  const { api, claude } = codexStepHarness(on, async route => {
    if (route === '/recover') return reply({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') return reply({ pending: true })
    if (route === '/wait') { reachedWait(); await gate; return reply({ error: 'bridge lost the thread' }, 500) }
    return reply({ error: `no route ${route}` }, 404)
  })

  const done = drainStep($.turn.step({ turnId: 'turn-midstream', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId: 'a-midstream' }))
  await atWait
  await clock.advance(30_000)
  failWait()
  const { chunks, result } = await done

  expect(claude.steps).toBe(0)
  expect(chunks[0]).toEqual({ kind: 'thinking', index: 0, text: '' })
  expect(chunks.find(c => (c as { kind: string }).kind === 'text')).toMatchObject({ index: 1 })
  expect(result.answer).toStartWith('[hetero-subagents error] step hook throw: bridge POST /wait 500')
})

// Incident class: the step waited on a spawn that never registered past the
// hook's 10 s budget; an overrun hook is skipped and the step reaches Claude.
test('a codex step whose hook overruns its budget ends with an error turn and never reaches Claude', { timeoutMs: 30_000 }, async ($, on) => {
  mock.clock(on)
  on('agent.spawn', () => new Promise(() => {}))
  const spawnArgs: AgentSpawnArgs = { prompt: 'Budget: 10 min\nwritable: /repo\nimplement it\nDone when: the test passes', subagentType: 'hetero-subagents:codex:gpt-6-luna', cwd: '/repo' }
  const { api, claude } = codexStepHarness(on, route => reply({ error: `no route ${route}` }, 404))
  void $.agent.spawn(spawnArgs).catch(() => {})

  const { result } = await drainStep($.turn.step({ turnId: 'turn-timeout', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId: 'a-timeout' }))

  expect(claude.steps).toBe(0)
  expect(result.answer).toStartWith('[hetero-subagents error] step hook timeout')
})

// Regression: a bridge start slower than the step budget was dropped from
// bridgeReady while still starting, so the next step spawned a second bridge on the same socket.
test('a bridge start slower than the step budget is reused on the next step, not started twice', { timeoutMs: 60_000 }, async ($, on) => {
  const clock = mock.clock(on)
  let spawns = 0
  const { promise: started, resolve: finishStart } = Promise.withResolvers<void>()
  const { api } = codexStepHarness(on, route => {
    if (route === '/recover') return reply({ found: true, type: LUNA, cwd: '/repo' })
    if (route === '/step') return reply({ text: 'done' })
    return reply({ error: `no route ${route}` }, 404)
  }, async () => { if (++spawns === 1) await started })

  const firstStep = drainStep($.turn.step({ turnId: 'turn-slow-1', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId: 'a-slow' }))
  await clock.advance(10_000)
  const first = await firstStep
  expect(first.result.answer).toContain('still starting')
  finishStart()
  await drainStep($.turn.step({ turnId: 'turn-slow-2', index: 0, model: 'gpt-6-luna', messageCount: api.length, agentId: 'a-slow' }))

  expect(spawns).toBe(1)
})

const listed = (id: string, type: string) => ({ id, type, description: id, status: 'running' })

// Regression: a hot reload left running agents on the stale definition model
// gpt-5.6-luna, which typeForModel no longer knew, so the step and its .catch
// fell through to next(e) and Anthropic answered 404.
test('a step on the stale definition model gpt-5.6-luna ends in codex or error text, never next(e)', async ($, on) => {
  mock.clock(on)
  let stepFails = false
  const steps: Record<string, unknown>[] = []
  on('agent.list', async () => ({ value: [listed('a-stale-typed', 'hetero-subagents:codex:gpt-6-luna')] }))
  const { api, claude } = codexStepHarness(on, route => {
    if (route === '/recover') return reply({ found: false })
    if (route === '/step') {
      if (stepFails) return reply({ error: 'codex app-server exited' }, 500)
      steps.push({})
      return reply({ threadId: 't-stale', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } })
    }
    return reply({ error: `no route ${route}` }, 404)
  })

  const served = await drainStep($.turn.step({ turnId: 'turn-stale-1', index: 0, model: 'gpt-5.6-luna', messageCount: api.length, agentId: 'a-stale-typed' }))
  expect(steps).toHaveLength(1)
  expect(served.result.answer).toBe('')

  const untyped = await drainStep($.turn.step({ turnId: 'turn-stale-2', index: 0, model: 'gpt-5.6-luna', messageCount: api.length, agentId: 'a-stale-untyped' }))
  expect(untyped.result.answer).toStartWith('[hetero-subagents error] cannot serve a-stale-untyped on codex')

  stepFails = true
  const thrown = await drainStep($.turn.step({ turnId: 'turn-stale-3', index: 0, model: 'gpt-5.6-luna', messageCount: api.length, agentId: 'a-stale-typed' }))
  expect(thrown.result.answer).toStartWith('[hetero-subagents error] step hook throw')

  expect(claude.steps).toBe(0)
})

// Regression: an Agent-tool model override ('opus') on a hetero-subagents spawn
// gave the step a Claude model; once a reload cleared the agents Map nothing
// marked it as codex's, so it ran on Claude.
test('a hetero-subagents agent with model override opus after the agents Map was cleared never calls next(e)', async ($, on) => {
  mock.clock(on)
  let stepFails = false
  const steps: Record<string, unknown>[] = []
  on('agent.list', async () => ({ value: [listed('a-opus', 'hetero-subagents:codex:gpt-6-luna'), listed('a-claude', 'general-purpose')] }))
  const { api, claude } = codexStepHarness(on, route => {
    if (route === '/recover') return reply({ found: false })
    if (route === '/step') {
      if (stepFails) return reply({ error: 'codex app-server exited' }, 500)
      steps.push({})
      return reply({ threadId: 't-opus', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } })
    }
    return reply({ error: `no route ${route}` }, 404)
  })

  await drainStep($.turn.step({ turnId: 'turn-opus-1', index: 0, model: 'opus', messageCount: api.length, agentId: 'a-opus' }))
  expect(steps).toHaveLength(1)
  stepFails = true
  const thrown = await drainStep($.turn.step({ turnId: 'turn-opus-2', index: 0, model: 'opus', messageCount: api.length, agentId: 'a-opus' }))
  expect(thrown.result.answer).toStartWith('[hetero-subagents error] step hook throw')
  expect(claude.steps).toBe(0)

  // A real Claude subagent still goes to Claude.
  await drainStep($.turn.step({ turnId: 'turn-claude', index: 0, model: 'opus', messageCount: api.length, agentId: 'a-claude' }))
  expect(claude.steps).toBe(1)
})

test('type keys pair each backend label with its model id', () => {
  const backendLabel = { codex: 'codex', acp: 'agy' } as const
  expect(Object.entries(TYPES).map(([name, type]) => `${backendLabel[type.backend]}:${type.model}`)).toEqual(Object.keys(TYPES))
})

// Regression caught: the limit left the generated codex config's top level, so codex never compacted before Claude's unknown-model window,
// or codex's own AGENTS.md loading came back on and the target repo's AGENTS.md reached the thread twice.
test('codex config carries the auto-compaction limit at top level', () => {
  const config = codexConfig('model = "m"\n[tools]\nweb_search = true\n', 150000)
  const topLevel = config.split(/^\[/m)[0]
  expect(topLevel).toMatch(/^model_auto_compact_token_limit = 150000$/m)
  expect(topLevel).toMatch(/^project_doc_max_bytes = 0$/m)
  expect(config).toMatch(/^\[agents\]\nenabled = false$/m)
})

// Regression caught: every bridge start rewrote the shared CODEX_HOME config.toml even when its content was unchanged, and codex 0.171.0
// fails every later turn of a live custom-permissions-profile thread on another bridge with "failed to load workspace requirements: invalid input parameter".
test('a bridge start leaves an unchanged codex config.toml unwritten and replaces a changed one atomically', () => {
  const files = new Map<string, string>([['/home/config.toml', 'same\n']])
  const writes: string[] = []
  const fsApi = {
    readFileSync: (p: string) => { const v = files.get(p); if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return v },
    writeFileSync: (p: string, v: string) => { writes.push(p); files.set(p, v) },
    renameSync: (from: string, to: string) => { writes.push(`${from}->${to}`); files.set(to, files.get(from) ?? ''); files.delete(from) },
  }
  expect(writeConfigIfChanged(fsApi, '/home/config.toml', 'same\n', 7)).toBe(false)
  expect(writes).toEqual([])
  expect(writeConfigIfChanged(fsApi, '/home/config.toml', 'next\n', 7)).toBe(true)
  expect(writes).toEqual(['/home/config.toml.7.tmp', '/home/config.toml.7.tmp->/home/config.toml'])
  expect(files.get('/home/config.toml')).toBe('next\n')
  files.clear(); writes.length = 0
  expect(writeConfigIfChanged(fsApi, '/home/config.toml', 'first\n', 7)).toBe(true)
  expect(files.get('/home/config.toml')).toBe('first\n')
})

// Regression caught: an edit to daemon/codex-config.mjs alone left the fingerprint unchanged, so a running bridge kept its old generated codex config.
test('bridge fingerprint changes when only codex-config.mjs changes', async () => {
  let config = 'export const v = 1\n'
  const fake = {
    plugin: { root: '/plugin' },
    ui: { log: () => {} },
    fs: { read: async (p: string) => (p.endsWith('codex-config.mjs') ? config : 'bridge source\n') },
  } as unknown as Parameters<typeof bridgeFingerprint>[0]
  const before = await bridgeFingerprint(fake)
  config = 'export const v = 2\n'
  expect(await bridgeFingerprint(fake)).not.toBe(before)
})

// Regression: the Codex implementer is graded by code-reviewer's style rules it never saw, misses the
// worktree's own AGENTS.md/CLAUDE.md (codex loads only AGENTS.md at its cwd), loses the owner's agent-agnostic
// rules (codex's isolated CODEX_HOME never loads ~/.codex/AGENTS.md), fails the step on one unreadable rule file,
// or still receives the main session's orchestration rules, which crowd its context into auto-compaction.
test("a codex thread's developer instructions carry the style rules and the worktree's rules, not main's orchestration rules", async ($, on) => {
  mock.clock(on)
  const agentId = 'a-instructions'
  const api: ApiMessage[] = [{ role: 'user', content: [
    { type: 'text', text: '<system-reminder>\nThe following deferred tools are now available via ToolSearch.\nEnterWorktree\n</system-reminder>' },
    { type: 'text', text: '<system-reminder>\n# Environment\n - Primary working directory: /wt/pkg\n</system-reminder>' },
    { type: 'text', text: '<system-reminder>\nCodebase and user instructions are shown below.\n\nContents of /home/test/.claude-personal/CLAUDE.md:\n## Delegation is pre-approved; size the unit, then commit to one strategy\n</system-reminder>' },
    { type: 'text', text: 'implement it' },
  ] }]
  const rows: SessionMessage[] = [row('user', 'implement it')]
  const files: Record<string, string> = {
    '/home/test/.claude/shared/agent-rules.md': '# Shared Agent Rules\n\n## Scope and shape of code\n- Stop at the first rung that holds.\n',
    '/home/test/.claude/shared/style-rules.md': "# Owner's standing style rules\n- **Type it safely.** An escape hatch is a defect: `as never`.\n",
    '/wt/AGENTS.md': 'Worktree rule: run bun test before reporting.\n',
    '/wt/CLAUDE.md': '@AGENTS.md\n',
    '/wt/pkg/.claude/CLAUDE.md': 'Package rule: keep exports sorted.\n',
  }
  const steps: Record<string, unknown>[] = []
  mock.env(on, { HOME: '/home/test' })
  on('session.id', async () => ({ value: 'test-session' }))
  on('ui.log', async () => ({ value: undefined }))
  on('tool.list', async () => ({ value: [] }))
  on('session.messages', async (_$, e) => ({ value: e.as === 'api' ? api : rows }))
  const unreadable = '/wt/pkg/AGENTS.md'
  on('fs.exists', async (_$, e) => ({ value: e.path in files || e.path === unreadable }))
  on('fs.read', async (_$, e) => e.path in files ? { value: files[e.path] } : { deny: `no file ${e.path}` })
  on('process.run', async (_$, e) => {
    if (e.argv[0] === 'git') return { value: { exitCode: 0, stdout: '/wt\npkg/\n', stderr: '' } }
    if (e.argv[0] === 'realpath') return { value: { exitCode: 0, stdout: `${e.argv.slice(1).join('\n')}\n`, stderr: '' } }
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: '{"ready":true}\n' }
    return { value: { code: 0, signal: null } }
  })
  on('http.fetch', async (_$, e) => {
    const route = new URL(e.url).pathname
    const json = (body: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } })
    if (route === '/recover') return json({ found: true, type: SOL, cwd: '/wt/pkg', writableRoots: ['/wt/pkg'] })
    if (route === '/step') { steps.push(JSON.parse(e.init?.body ?? '{}') as Record<string, unknown>); return json({ pending: true }) }
    if (route === '/wait') return json({ threadId: 'thread-instructions', resumed: false, bridgePid: 1, codexPid: 2, final: { text: 'done', status: 'completed', errors: [] } })
    return { value: { status: 404, ok: false, headers: {}, text: `no route ${route}` } }
  })

  const stream = $.turn.step({ turnId: 'turn-instructions', index: 0, model: 'gpt-6.1-sol', messageCount: api.length, agentId })
  let r = await stream.next()
  while (!r.done) r = await stream.next()
  const instructions = String(steps[0]?.developerInstructions)
  expect(instructions).toStartWith('You are running as a subagent inside a Claude Code session')
  expect(instructions).toContain('# Environment\n - Primary working directory: /wt/pkg')
  expect(instructions).toContain('1. Baseline: run the brief\'s verify command before editing')
  expect(instructions).toContain('7. Stage your changes with git add and leave every commit to the Claude session: the sandbox blocks the signing socket, so a commit made here fails.')
  expect(instructions).toContain('## Scope and shape of code\n- Stop at the first rung that holds.')
  expect(instructions.indexOf('# Shared Agent Rules')).toBeGreaterThan(instructions.indexOf('## Your role'))
  expect(instructions).toContain("# Owner's standing style rules\n- **Type it safely.**")
  expect(instructions).not.toContain(`Contents of ${unreadable}`)
  expect(instructions).toContain('Contents of /wt/AGENTS.md:\nWorktree rule: run bun test before reporting.')
  expect(instructions).toContain('Contents of /wt/pkg/.claude/CLAUDE.md:\nPackage rule: keep exports sorted.')
  // /wt/CLAUDE.md only imports AGENTS.md, which is already in, so it adds nothing.
  expect(instructions.split('Worktree rule').length).toBe(2)
  expect(instructions).not.toContain('Contents of /wt/CLAUDE.md')
  expect(instructions).not.toContain('Delegation is pre-approved')
  expect(instructions).not.toContain('deferred tools')
})

// Regression: a code-writing brief with no finish line reaches codex, and the worker decides for itself when a partial change is done.
test('a codex spawn whose brief writes code but names no Done when: line is denied with the brief fix', async ($, on) => {
  let spawnCalls = 0
  on('process.run', async (_$, e) => ({ value: { exitCode: e.argv[0] === 'test' ? 0 : 128, stdout: '', stderr: '' } }))
  on('agent.spawn', async () => { spawnCalls++; return { agentId: 'must-not-spawn', model: 'gpt-6.1-sol' } })

  const result = await $.agent.spawn({ prompt: 'Budget: 20 min\nwritable: /repo\nImplement the change', subagentType: 'hetero-subagents:codex:gpt-6.1-sol', cwd: '/repo' } satisfies AgentSpawnArgs)

  expect(result.deny).toBe('Codex subagent spawn denied: prompt is missing the required Done when: line; add a line `Done when: <a failing test that must pass, or a concrete input -> output>` to the brief.')
  expect(spawnCalls).toBe(0)
  expect(doneWhenError('writable: /repo\nDone when:\nfix it', ['/repo'])).toContain('missing the required Done when: line')
  expect(doneWhenError('writable: /repo\nDone when: `bun test` passes 46/46', ['/repo'])).toBeUndefined()
})
