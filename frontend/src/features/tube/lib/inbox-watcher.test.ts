import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { ApiError } from '@/lib/api/client'

import type { Inbox, InboxItem } from '../types'
import { BASE_BACKOFF_MS, backoffMs, InboxWatcher, MAX_BACKOFF_MS, MIN_ROUND_MS } from './inbox-watcher'

const item = (id: string): InboxItem => ({ video: { source: 'youtube', id, title: `Made-up ${id}`, is_live: false }, sent_at: '2026-11-30T10:00:00Z', dismissed: false })

/** A fake server: each wait() takes the next scripted answer (a value, an error, or
 * "hang" until aborted), and records what it was asked. */
function server(script: (Inbox | Error | 'hang')[]) {
  const calls: { after: number; signal: AbortSignal }[] = []
  const wait = vi.fn((after: number, signal: AbortSignal) => {
    calls.push({ after, signal })
    const next = script.shift() ?? 'hang'
    if (next === 'hang') return new Promise<Inbox>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
  })
  return { wait, calls }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('hands over new videos and waits again from the new cursor', async () => {
  const s = server([{ items: [item('vid00000001')], cursor: 20 }])
  const onItems = vi.fn()
  const w = new InboxWatcher(10, { wait: s.wait, onItems, onRefused: vi.fn() })
  w.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(onItems).toHaveBeenCalledWith([item('vid00000001')], 20)
  expect(s.calls.map((c) => c.after)).toEqual([10, 20])
  w.stop()
  expect(s.calls[1].signal.aborted).toBe(true)
})

it('backs off on server and network errors, doubling up to a minute', async () => {
  const s = server([new ApiError(502, 'Bad Gateway'), new TypeError('Failed to fetch'), new ApiError(500, 'oops')])
  const w = new InboxWatcher(5, { wait: s.wait, onItems: vi.fn(), onRefused: vi.fn() })
  w.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(s.wait).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(BASE_BACKOFF_MS - 1)
  expect(s.wait).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(s.wait).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(2 * BASE_BACKOFF_MS)
  expect(s.wait).toHaveBeenCalledTimes(3)
  await vi.advanceTimersByTimeAsync(4 * BASE_BACKOFF_MS)
  expect(s.wait).toHaveBeenCalledTimes(4)
  expect(backoffMs(20)).toBe(MAX_BACKOFF_MS)
  w.stop()
})

it('stops for good on a 4xx and says so (never retried)', async () => {
  const s = server([new ApiError(401, 'not authenticated')])
  const onRefused = vi.fn()
  const w = new InboxWatcher(5, { wait: s.wait, onItems: vi.fn(), onRefused })
  w.start()
  await vi.advanceTimersByTimeAsync(10 * MAX_BACKOFF_MS)
  expect(s.wait).toHaveBeenCalledTimes(1)
  expect(onRefused).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }))
  expect(w.active).toBe(false)
})

it("doesn't spin when empty answers come back at once", async () => {
  const empty = { items: [], cursor: 5 }
  const s = server([empty, empty, empty])
  const w = new InboxWatcher(5, { wait: s.wait, onItems: vi.fn(), onRefused: vi.fn() })
  w.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(s.wait).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(MIN_ROUND_MS)
  expect(s.wait).toHaveBeenCalledTimes(2)
  w.stop()
})

it('a stop while backing off cancels the retry; start resumes at once', async () => {
  const s = server([new ApiError(503, 'busy')])
  const w = new InboxWatcher(5, { wait: s.wait, onItems: vi.fn(), onRefused: vi.fn() })
  w.start()
  await vi.advanceTimersByTimeAsync(0)
  w.stop()
  await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS)
  expect(s.wait).toHaveBeenCalledTimes(1)
  w.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(s.wait).toHaveBeenCalledTimes(2)
  w.stop()
})
