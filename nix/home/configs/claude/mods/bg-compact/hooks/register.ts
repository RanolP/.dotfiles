import type { Register } from 'claude-code'
import { compact } from './precompact'

export const register: Register = on => {
  on('session.compact', async ($, e, next) => {
    let handed: ReturnType<typeof next> | undefined
    const once = (input: typeof e) => handed ??= next(input)
    const transcript = () => $.session.info().then(i => i.transcriptPath || undefined)
    // Any failure here leaves the engine's compaction as it was, with one debug line.
    try { return await compact(e, once, transcript) }
    catch (err) {
      try { await $.ui.log(`[bg-compact] session.compact fell through (${String(err).slice(0, 200)})`, { to: 'debug' }) } catch {}
      return handed ?? next(e)
    }
  })
}
