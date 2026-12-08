import type { SessionCompactInput, SessionCompactResult, SessionMessage } from 'claude-code'

// The engine precomputes the compaction summary itself ("precomputeCompactionEnabled") and swaps it in with the kept tail
// referenced, not rewritten (compact_boundary.compactMetadata.preservedSegment). A hook that answers with `{ messages }`
// loses that: the engine rewrites every returned row as a new transcript row, and T3 Code, which keys rows by uuid,
// draws them again (measured 2026-12-08: 15 of 15 hook-answered compactions rewrote 11-153 old rows). So this mod only
// steers what the engine's own summary covers, and never answers a main-thread compaction itself.

export function summaryDirectives(transcript?: string): string {
  return [
    'Write the summary for yourself: the same agent will carry on the work from it, with the summary in place of the turns it covers.',
    'Keep exact file paths, commands, commit SHAs, identifiers and numbers as they appear in the transcript.',
    'Cover, under these headings:',
    '1. Task: the request that opened the session, quoted verbatim; then each instruction of the user\'s that still governs the remaining work, quoted in their own words.',
    'Close every one-shot request already carried out with "done" and the time it was done ("restart the dev server: done 17:31"), so the resumed agent reads it as finished and never carries it out again.',
    '2. Current work: what was in progress, its intent, and the very next action.',
    '3. Plan: the remaining items in order, each with its status.',
    '4. Done when: how each remaining item will be verified (the command, test or evidence).',
    '5. Artifacts: the exact paths, commits, commands and URLs to reopen.',
    ...(transcript ? [`The full transcript stays on disk at ${transcript}: list that path first under Artifacts, so a detail this summary leaves out is searched there with rg rather than guessed.`] : []),
    '6. Decisions: what was decided and why.',
    '7. Open questions: what is unresolved or waiting on the user.',
    'After compaction a wayseeker section re-attaches the user\'s open instructions, each with an @id: cite that @id where an instruction you quote matches one, and still quote the user verbatim, since the section is an extracted paraphrase.',
  ].join('\n')
}

const isBare = (m: SessionMessage) => m.toolUses.length === 0 && (m.toolResults ?? []).length === 0
const isReminderRow = (m: SessionMessage) => isBare(m) && m.role === 'user' && /^\s*(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+$/.test(m.text)

// Rebuilt WITHOUT the handle: a handled row keeps its old parent and message id,
// and on --resume the loader pulls the pre-compaction chain back in.
const strip = (m: SessionMessage): SessionMessage =>
  ({ role: m.role, text: m.text, toolUses: m.toolUses, ...(m.toolResults ? { toolResults: m.toolResults } : {}) })

// A subagent opens on harness reminders no later row repeats, the
// SubagentHandback delivery rule among them. The engine summary of a subagent
// dropped them, and the worker then ended on plain text its caller never got,
// so each one the compacted rows lack goes back right after the summary.
export const keepSpawnReminders = (before: readonly SessionMessage[], after: readonly SessionMessage[]): SessionMessage[] => {
  const firstReply = before.findIndex(m => m.role === 'assistant')
  const missing = before.slice(0, firstReply < 0 ? before.length : firstReply)
    .filter(m => isReminderRow(m) && !after.some(kept => kept.text === m.text)).map(strip)
  const [summary] = after
  return summary && missing.length ? [summary, ...missing, ...after.slice(1)] : [...after]
}

// The session.compact hook body. Only the precompute probe carries the directives: instructions on the compaction that
// would swap the precomputed summary in make the engine refuse it (reason "hook_rewrite") and summarize again in the
// foreground. Instructions typed after /compact pass through as the user's own.
export async function compact(
  e: SessionCompactInput,
  next: (e: SessionCompactInput) => Promise<SessionCompactResult>,
  transcript: () => Promise<string | undefined>,
): Promise<SessionCompactResult> {
  if (e.agentId !== undefined) {
    const result = await next(e)
    return Array.isArray(e.messages) && 'messages' in result && result.messages ? { ...result, messages: keepSpawnReminders(e.messages, result.messages) } : result
  }
  if (e.trigger !== 'precompute' || e.instructions?.trim()) return next(e)
  return next({ ...e, instructions: summaryDirectives(await transcript().catch(() => undefined)) })
}
