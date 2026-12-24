import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createTimers } from './timers'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

it('repeats, or runs once, until stopped', () => {
  const timers = createTimers()
  const [often, once, never] = [vi.fn(), vi.fn(), vi.fn()]
  const stop = timers.every(100, often)
  timers.after(150, once)
  timers.after(150, never)()
  vi.advanceTimersByTime(350)
  stop()
  vi.advanceTimersByTime(500)
  expect([often, once, never].map((f) => f.mock.calls.length)).toEqual([3, 1, 0])
  expect(vi.getTimerCount()).toBe(0)
})

it('held, nothing runs, not even what is added meanwhile; then they go on, but not the stopped or the done', () => {
  const timers = createTimers()
  const [often, once, done, stopped, late] = [vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn()]
  timers.every(100, often)
  timers.after(50, done)
  timers.after(300, once)
  const stop = timers.every(100, stopped)
  vi.advanceTimersByTime(60)
  timers.hold()
  timers.hold()
  timers.every(100, late)
  stop()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(1000)
  timers.go()
  timers.go()
  vi.advanceTimersByTime(300)
  expect([often, once, done, stopped, late].map((f) => f.mock.calls.length)).toEqual([3, 1, 1, 0, 3])
})
