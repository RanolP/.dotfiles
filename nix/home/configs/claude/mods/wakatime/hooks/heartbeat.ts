export const INTERVAL_MS = 60_000

// One slot per main session: a subagent's events carry the parent's session id, so they share its slot.
export function throttle(now: () => number) {
  const last = new Map<string, number>()
  return (key: string): boolean => {
    const t = now()
    if (t - (last.get(key) ?? -Infinity) < INTERVAL_MS) return false
    last.set(key, t) // claimed before the spawn so concurrent events cannot double-send
    return true
  }
}
