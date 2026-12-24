import { expect, it, vi } from 'vitest'

import { ApiError } from './api/client'
import { createQueryClient } from './query-client'

/** How often a query that fails like this is asked, retries included. */
async function asks(error: Error) {
  vi.useFakeTimers()
  try {
    const queryFn = vi.fn(() => Promise.reject(error))
    const done = createQueryClient().fetchQuery({ queryKey: ['x'], queryFn, retry: createQueryClient().getDefaultOptions().queries!.retry }).catch(() => {})
    await vi.advanceTimersByTimeAsync(60_000)
    await done
    return queryFn.mock.calls.length
  } finally {
    vi.useRealTimers()
  }
}

it.each([
  ['YouTube blocks the server', new ApiError(503, 'x', 'youtube_blocked'), 1],
  ["an extension's source does", new ApiError(503, 'x', 'example_blocked'), 1],
  ['a wrong request', new ApiError(404, 'x'), 1],
  ['another 503', new ApiError(503, 'x', 'quota'), 3],
  ['blocked, but not so the reason says', new ApiError(503, 'example_blocked'), 3],
  ['no network', new Error('offline'), 3],
])('asks again by itself or not: %s', async (_name, error, times) => {
  expect(await asks(error)).toBe(times)
})

it("a blocked query isn't asked again on coming back to the page or online", () => {
  const { refetchOnWindowFocus, refetchOnReconnect } = createQueryClient().getDefaultOptions().queries!
  const query = (reason: string) => ({ state: { error: new ApiError(503, 'x', reason) } }) as never
  for (const refetch of [refetchOnWindowFocus, refetchOnReconnect] as ((q: never) => boolean)[]) {
    expect(refetch(query('example_blocked'))).toBe(false)
    expect(refetch(query('quota'))).toBe(true)
  }
})
