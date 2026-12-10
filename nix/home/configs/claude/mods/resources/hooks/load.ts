import type { OwnedResource, ResourceIo } from './resources'

const run = async (io: ResourceIo, argv: string[]) => {
  try {
    const result = await io.run(argv, { timeoutMs: 1000 })
    if (result.exitCode === 0) return result.stdout.trim()
    io.log(`resources: ${JSON.stringify(argv)} failed: ${result.stderr}`)
  } catch (err) { io.log(`resources: ${JSON.stringify(argv)} failed: ${String(err)}`) }
  return undefined
}

export const AGENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
export const CRITICAL_PRESSURE = 4
export const startedBy = (agentId: unknown) => typeof agentId === 'string' && agentId ? `worker ${agentId}` : 'main'

export const memoryPressure = async (io: ResourceIo) => {
  const raw = await run(io, ['/usr/sbin/sysctl', '-n', 'kern.memorystatus_vm_pressure_level'])
  const level = Number(raw)
  return Number.isFinite(level) && level > 0 ? level : 1
}

export const loadReading = async (io: ResourceIo) => {
  const macLoad = await run(io, ['/usr/sbin/sysctl', '-n', 'vm.loadavg'])
  const rawLoad = macLoad ?? await io.read('/proc/loadavg')
  const one = Number(rawLoad?.replace(/[{}]/g, '').trim().split(/\s+/)[0])
  const rawCores = await run(io, ['/usr/sbin/sysctl', '-n', 'hw.ncpu']) ?? await run(io, ['nproc'])
  const cores = Math.max(1, Number(rawCores) || 1)
  return { one: Number.isFinite(one) ? one : 0, cores }
}

export const loadLine = async (io: ResourceIo) => {
  const { one, cores } = await loadReading(io)
  return `load ${one.toFixed(1)}/${cores} cores (${one / cores >= 0.8 ? 'high' : 'normal'})`
}

const candidates = (owned: OwnedResource[]) => owned
  .filter(r => ['process', 'android-emulator', 'ios-simulator', 'metro', 'web-dev'].includes(r.kind))
  .sort((a, b) => (b.rss ?? 0) - (a.rss ?? 0))

const candidateLines = (owned: OwnedResource[]) => candidates(owned)
  .map(r => r.pid === undefined ? `${r.kind} ${r.label}` : `pid ${r.pid} ${Math.round((r.rss ?? 0) / 1024)} MB ${r.label.slice(0, 80)} (started by ${startedBy(r.agentId)})`)

export const pressureNotes = (level: number, one: number, cores: number, owned: OwnedResource[]) => {
  const notes: string[] = []
  if (level >= CRITICAL_PRESSURE) notes.push(`memory pressure level ${level} (critical).`)
  if (one > cores) notes.push(`load ${one.toFixed(1)} > ${cores} cores.`)
  if (!notes.length) return notes
  const lines = candidateLines(owned)
  notes.push(lines.length
    ? `${lines.join('\n')}\nstop the ones you no longer need and hold off on new heavy jobs until this clears; tell the user what you stopped.`
    : 'Check the processes you started (`ps -o pid,rss,stat,command -U $USER`), stop the heavy ones that are yours, and hold off on new heavy jobs until this clears; tell the user what you stopped.')
  return notes
}

const splitSegments = (command: string): string[] => {
  const segments: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote) {
      if (ch === quote) quote = undefined
      else if (ch === '\\' && quote === '"' && i + 1 < command.length) { current += ch + command[++i]!; continue }
      current += ch
      continue
    }
    if (ch === '\\' && i + 1 < command.length) { current += ch + command[++i]!; continue }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue }
    if (ch === ';' || ch === '\n' || ch === '|') {
      if (ch === '|' && command[i + 1] === '|') i++
      if (current.trim()) segments.push(current.trim())
      current = ''
      continue
    }
    if (ch === '&' && command[i + 1] === '&') {
      i++
      if (current.trim()) segments.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) segments.push(current.trim())
  return segments
}

const INSPECT_OR_STOP_BINS = new Set([
  'kill', 'pkill', 'killall',
  'ps', 'pgrep', 'top', 'vm_stat', 'sysctl', 'memory_pressure', 'lsof', 'uptime', 'free',
  'head', 'tail', 'grep', 'rg', 'awk', 'sort', 'cut', 'wc', 'tr', 'uniq', 'true',
])

const isCleanupOrInspectSegment = (segment: string): boolean => {
  const raw = segment.trim().split(/\s+/).filter(Boolean)
  let i = 0
  while (i < raw.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(raw[i]!) || ['env', 'command', 'builtin', 'sudo'].includes(raw[i]!))) i++
  const words = raw.slice(i)
  if (!words.length) return true
  const bin = words[0]!.split('/').at(-1) ?? ''
  if (INSPECT_OR_STOP_BINS.has(bin)) return true
  if ((bin === 'gradlew' || bin === 'gradle') && words.includes('--stop')) return true
  if (bin === 'docker' && ['ps', 'stop', 'kill', 'rm'].includes(words[1] ?? '')) return true
  if (bin === 'docker' && words[1] === 'compose' && words[2] === 'down') return true
  if (bin === 'xcrun' && words[1] === 'simctl' && ['shutdown', 'list'].includes(words[2] ?? '')) return true
  if (bin === 'adb' && ((words[1] === 'emu' && words[2] === 'kill') || words[1] === 'devices')) return true
  if (bin === 'launchctl' && ['stop', 'unload', 'bootout', 'list'].includes(words[1] ?? '')) return true
  if (bin === 'tmux' && ['kill-server', 'kill-session', 'kill-pane', 'ls', 'list-sessions'].includes(words[1] ?? '')) return true
  return false
}

export const isCleanupOrInspectCommand = (command: string): boolean => {
  const segments = splitSegments(command)
  return segments.length > 0 && segments.every(isCleanupOrInspectSegment)
}

export const guardPressure = (command: string, owned: OwnedResource[], level: number): string | undefined => {
  if (level < CRITICAL_PRESSURE || isCleanupOrInspectCommand(command)) return undefined
  const lines = candidateLines(owned)
  const tail = lines.length
    ? `${lines.join('\n')}\nStop heavy processes (kill, TaskStop, ./gradlew --stop) or wait for pressure to drop below critical before starting new commands.`
    : 'Inspect your processes (`ps -o pid,rss,stat,command -U $USER`) and stop heavy ones (kill, TaskStop, ./gradlew --stop) or wait for pressure to drop below critical before starting new commands.'
  return `memory pressure is critical (level ${level}); new Bash commands are blocked to prevent a system reset.\n${tail}`
}

// The pressure situation a session was last told about. A note repeated on every tool call while pressure
// persists fills the context and keeps the model re-handling a settled alert, so a session hears it once
// per change: pressure level, load over cores, or the set of heavy processes it owns.
const lastPressure = new Map<string, string>()
const pressureKey = (level: number, one: number, cores: number, owned: OwnedResource[]) =>
  [level, one > cores, ...candidates(owned).map(r => r.pid ?? r.label).sort()].join('|')

export const loadNotices = async (io: ResourceIo, pid: number | undefined, owned: OwnedResource[], preReadLevel?: number, session?: string) => {
  if (pid !== undefined) {
    const nice = await run(io, ['/bin/ps', '-p', String(pid), '-o', 'nice='])
    // renice -n is an increment on macOS, so set the absolute value, and only when it must rise (non-root cannot lower it back).
    if (nice !== undefined && Number(nice) < 15) await run(io, ['renice', '15', '-p', String(pid)])
  }
  const level = preReadLevel ?? await memoryPressure(io)
  const { one, cores } = await loadReading(io)
  const notes = pressureNotes(level, one, cores, owned)
  if (session === undefined) return notes
  const key = pressureKey(level, one, cores, owned)
  if (lastPressure.get(session) === key) return []
  lastPressure.set(session, key)
  return notes
}

type ProcessRow = { pid: number; ppid: number; rss: number; stat: string; command: string }
const executable = (command: string) => command.split(/\s+/)[0]?.split('/').at(-1) ?? ''
const agent = (command: string) => ['claude', 'codex', 'agy'].includes(executable(command))
const shell = (command: string) => ['bash', 'zsh', 'sh', 'dash', 'fish'].includes(executable(command).replace(/^-/, ''))
export const processRows = (output: string) => {
  const rows = new Map<number, ProcessRow>()
  for (const line of output.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/)
    if (m) rows.set(Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]), stat: m[4] ?? '', command: m[5] ?? '' })
  }
  return rows
}
export const infrastructure = (command: string) => agent(command) || shell(command)
export const shellJobs = (output: string, root: number): ProcessRow[] => {
  const rows = processRows(output)
  return [...rows.values()].filter(row => {
    if (agent(row.command) || shell(row.command) || row.stat.startsWith('Z')) return false
    const seen = new Set<number>()
    const walk = (pid: number, hasShell: boolean): boolean => {
      if (seen.has(pid)) return false
      seen.add(pid)
      const parent = rows.get(rows.get(pid)?.ppid ?? 0)
      if (!parent) return false
      if (agent(parent.command)) return parent.pid === root && hasShell
      return walk(parent.pid, hasShell || shell(parent.command))
    }
    return walk(row.pid, false)
  })
}
