import { expect, test } from 'claude-code/testing'
import type { SessionCompactInput, SessionMessage } from 'claude-code'
import { summaryDirectives } from '../hooks/precompact'

const user = (text: string): SessionMessage => ({ role: 'user', text, toolUses: [] })
const assistant = (text: string): SessionMessage => ({ role: 'assistant', text, toolUses: [] })
// As session.compact hands them over: each row stamped with the engine's handle.
const handled = (rows: readonly SessionMessage[]) => rows.map((m, i) => ({ ...m, handle: `h${i}` }))
const ROWS = handled([user('fix the build'), assistant('done')])

// Regression: a summary that drops the next action and how each remaining item is verified, so the resumed agent
// re-derives its plan, and one that trusts its own stale paraphrase over the wayseeker section re-attached after it.
test('the summary directives ask for a task brief in heading order', () => {
  const text = summaryDirectives()
  const headings = ['1. Task:', '2. Current work:', '3. Plan:', '4. Done when:', '5. Artifacts:', '6. Decisions', '7. Open questions:'].map(h => text.indexOf(h))
  expect(headings.every(i => i >= 0)).toBe(true)
  expect([...headings].sort((a, b) => a - b)).toEqual(headings)
  expect(text).toContain('quoted in their own words')
  expect(text).toContain('@id')
  // Regression (2026-11-27): a finished one-shot restart request carried as pending was carried out again and killed Firefox.
  expect(text).toContain('done 17:31')
  expect(summaryDirectives('/p/t.jsonl')).toContain('/p/t.jsonl')
})

// The test's own session.compact hook stands for the engine beneath the plugin.
function engine(on: any, infoThrows = false) {
  on('session.info', () => { if (infoThrows) throw new Error('info gone'); return { value: { transcriptPath: '/data/s1.jsonl' } } })
  on('ui.log', () => ({ value: undefined }))
  const calls: SessionCompactInput[] = []
  on('session.compact', (_$: any, e: SessionCompactInput) => { calls.push(e); return { messages: [user('ENGINE SUMMARY')] } })
  return calls
}

// Regression: the mod answered main-thread compactions with its own { messages }, which the engine rewrote as new rows
// and T3 Code drew a second time. The precompute probe now only gains the directives, and the engine does the rest.
test('a precompute compaction reaches the engine with the summary directives as instructions', async ($, on) => {
  const calls = engine(on)
  await $.session.compact({ trigger: 'precompute', messages: ROWS } as any)
  expect(calls.length).toBe(1)
  expect(calls[0]?.instructions).toBe(summaryDirectives('/data/s1.jsonl'))
})

// Regression: instructions on the auto compaction make the engine refuse the precomputed summary ("hook_rewrite") and
// summarize again in the foreground; the user's own /compact instructions must reach the engine unchanged.
test('auto and instructed manual compactions reach the engine unchanged', async ($, on) => {
  const calls = engine(on)
  await $.session.compact({ trigger: 'auto', messages: ROWS } as any)
  await $.session.compact({ trigger: 'manual', instructions: 'focus on tests', messages: ROWS } as any)
  expect(calls.map(c => c.instructions)).toEqual([undefined, 'focus on tests'])
})

// Regression: an exception inside the bg-compact hook fails the compaction instead of leaving it to the engine.
test('a failure to read the transcript path still compacts, without the path', async ($, on) => {
  const calls = engine(on, true)
  const r = await $.session.compact({ trigger: 'precompute', messages: ROWS } as any)
  expect(calls.length).toBe(1)
  expect(calls[0]?.instructions).toBe(summaryDirectives())
  if (!('messages' in r) || !r.messages) throw new Error('no messages')
  expect(r.messages[0]!.text).toBe('ENGINE SUMMARY')
})

// Regression: the engine summary drops opening harness reminders, including the worker handback rule.
test('a subagent compaction keeps the opening system-reminder rows that the engine summary dropped', async ($, on) => {
  const calls = engine(on)
  const reminders = [user('<system-reminder>Use SubagentHandback to deliver the result.</system-reminder>'), user('<system-reminder>Keep the assignment.</system-reminder>')]
  const rows = handled([...reminders, user('fix the build'), assistant('working'), user('<system-reminder>Later reminder</system-reminder>')])
  const result = await $.session.compact({ trigger: 'auto', agentId: 'worker', messages: rows })
  expect(calls.length).toBe(1)
  expect(calls[0]?.agentId).toBe('worker')
  if (!('messages' in result) || !result.messages) throw new Error('no messages')
  expect(result.messages).toEqual([user('ENGINE SUMMARY'), ...reminders])
})
