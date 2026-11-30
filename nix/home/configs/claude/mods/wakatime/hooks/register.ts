import type { EngineInterface, Register } from 'claude-code'
import { throttle } from './heartbeat'

const MOD_VERSION = '0.1.0'

async function sync($: EngineInterface) {
  const cwd = await $.session.cwd()
  const { version } = await $.session.version()
  const home = await $.env.get('HOME')
  // The old plugin ran with HOME=/nonexistent; give the CLI a real home when HOME is unusable.
  const user = await $.env.get('USER')
  const realHome = home && (await $.fs.exists(home)) ? undefined : user ? `/Users/${user}` : undefined
  const args = ['--sync-ai-activity', '--plugin', `claude-code/${version} claude-code-wakatime-mod/${MOD_VERSION}`, '--project-folder', cwd]
  const env = realHome ? { WAKATIME_HOME: realHome } : undefined
  const run = (bin: string) => $.process.run([bin, ...args], { env, timeoutMs: 60_000 })
  // PATH first, then the CLI the wakatime installer leaves in ~/.wakatime.
  const res = await run('wakatime-cli').catch(() => run(`${realHome ?? home}/.wakatime/wakatime-cli`))
  if (res.exitCode !== 0) throw new Error(`wakatime-cli exit ${res.exitCode}: ${res.stderr.slice(0, 200)}`)
}

const due = throttle(Date.now)

// Never blocks or alters the event: runs after next(e) has answered, every failure ends as one debug line.
async function fire($: EngineInterface) {
  try { if (due(await $.session.id())) await sync($) }
  catch (err) { try { await $.ui.log(`[wakatime] heartbeat failed (${String(err).slice(0, 200)})`, { to: 'debug' }) } catch {} }
}

export const register: Register = (on) => {
  on('tool.call', async ($, e, next) => { const r = await next(e); void fire($); return r })
  on('prompt.submit', async ($, e, next) => { const r = await next(e); void fire($); return r })
  on('session.compact', async ($, e, next) => { const r = await next(e); void fire($); return r })
  on('turn.complete', async ($, e, next) => { const r = await next(e); void fire($); return r })
  on('session.end', async ($, e, next) => { const r = await next(e); void fire($); return r })
}
