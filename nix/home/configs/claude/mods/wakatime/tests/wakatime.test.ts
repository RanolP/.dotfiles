import { expect, test } from 'claude-code/testing'
import { INTERVAL_MS, throttle } from '../hooks/heartbeat'

// Regression: a second event within 60 s for the same session does not spawn wakatime-cli; a subagent event shares its parent's throttle.
test('throttle sends once per session per minute', () => {
  let t = 1_000_000
  const due = throttle(() => t)
  expect(due('parent')).toBe(true)
  t += 10_000
  expect(due('parent')).toBe(false) // the key a subagent event resolves to is the parent's
  expect(due('other')).toBe(true)
  t += INTERVAL_MS
  expect(due('parent')).toBe(true)
})
