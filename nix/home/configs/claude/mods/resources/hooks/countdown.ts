import type { Register } from 'claude-code'

// Budget countdown for subagents: a spawn prompt whose first line is `Budget: <N> min`
// makes every tool call of that subagent carry one elapsed/budget line.
const BUDGET_FIRST_LINE = /^\s*Budget:\s*(\d+(?:\.\d+)?)\s*min\b/i

export const budgetLine = (prompt: unknown): number | undefined => {
  if (typeof prompt !== 'string') return undefined
  const m = BUDGET_FIRST_LINE.exec(prompt.split('\n', 1)[0] ?? '')
  const n = m ? Number(m[1]) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export const countdownLine = (elapsedMs: number, budgetMin: number): string => {
  const elapsedMin = Math.max(0, elapsedMs) / 60000
  const pct = Math.round((elapsedMin / budgetMin) * 100)
  // The phase follows the shown percentage, so "(75%)" never sits beside the 50-75 text.
  const phase = pct < 50 ? 'Work normally.'
    : pct < 75 ? 'Open no new approach; finish the current one.'
    : pct < 100 ? 'Stop exploring: verify the best result so far and write your report.'
    : 'Over budget: report now with what you have and what is left.'
  return `⏱ ${Math.round(elapsedMin)}/${budgetMin} min elapsed (${pct}%). ${phase}`
}

export const registerCountdown: Register = (on) => {
  // No agent-end event exists in the API, so entries stay for the session.
  const agents = new Map<string, { startMs: number; budgetMin: number }>()

  on('agent.spawn', async ($, e, next) => {
    const budgetMin = budgetLine((e as { prompt?: unknown }).prompt)
    const r = await next(e)
    try {
      const id = (r as { agentId?: string }).agentId
      if (budgetMin !== undefined && id) agents.set(id, { startMs: await $.clock.now(), budgetMin })
    } catch (err) { $.ui.log(`countdown: spawn failed (${String(err).slice(0, 160)})`, { to: 'debug' }) }
    return r
  })

  on('tool.call', { tool: /.*/ }, async ($, e, next) => {
    const result = await next(e)
    try {
      const id = (e as { agentId?: string }).agentId
      const tracked = id ? agents.get(id) : undefined
      if (!tracked || 'deny' in result) return result
      const line = countdownLine(await $.clock.now() - tracked.startMs, tracked.budgetMin)
      return { ...result, context: [...('context' in result ? result.context ?? [] : []), line] }
    } catch (err) {
      $.ui.log(`countdown: tool call failed (${String(err).slice(0, 160)})`, { to: 'debug' })
      return result
    }
  })
}
