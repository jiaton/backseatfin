import { useQuery } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { api, unwrap } from '@/lib/api/client'
import { SESSION_KEY } from '@/lib/query-client'
import { createWrapper } from '@/test/render'

import { useInboxWatch } from './use-inbox-watch'

const card = (id: string) => ({ id, title: `Made-up ${id}`, channel_name: 'Example Channel', is_live: false })
const old = { video: card('vid00000001'), sent_at: '2026-01-01T10:00:00Z', dismissed: false }
let waits: string[] = []
/** What the next wait answers: an item, or nothing (it hangs, like a quiet long poll). */
let next: unknown[] = []
const server = setupServer(
  http.get('*/api/tube/inbox', () => HttpResponse.json({ items: [old], cursor: 100 })),
  http.get('*/api/tube/inbox/wait', async ({ request }) => {
    waits.push(new URL(request.url).searchParams.get('after') ?? '')
    const item = next.shift()
    if (!item) await delay('infinite')
    return HttpResponse.json({ items: [item], cursor: 200 })
  }),
)

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  waits = []
  next = []
  setHidden(false)
})
afterAll(() => server.close())

it('waits from the inbox cursor and shows what arrives (not what was there before)', async () => {
  const fresh = { video: card('vid00000002'), sent_at: new Date().toISOString(), dismissed: false }
  next = [fresh]
  const { result } = renderHook(() => useInboxWatch(), { wrapper: createWrapper() })
  await waitFor(() => expect(result.current.item?.video.id).toBe('vid00000002'))
  await waitFor(() => expect(waits).toEqual(['100', '200']))
  act(() => result.current.close())
  expect(result.current.item).toBeUndefined()
})

/** An inbox of one undismissed video sent `minutes` ago, stamped as the API sends it:
 * UTC with its offset ("…Z"), so the age is the same in every time zone. */
function inboxSentMinutesAgo(minutes: number) {
  const sentAt = new Date(Date.now() - minutes * 60_000).toISOString()
  expect(sentAt.endsWith('Z')).toBe(true)
  server.use(http.get('*/api/tube/inbox', () => HttpResponse.json({ items: [{ video: card('vid00000003'), sent_at: sentAt, dismissed: false }], cursor: 100 })))
}

it('greets the car with a video sent 5 minutes before it opened', async () => {
  inboxSentMinutesAgo(5)
  const { result } = renderHook(() => useInboxWatch(), { wrapper: createWrapper() })
  await waitFor(() => expect(result.current.item?.video.id).toBe('vid00000003'))
})

it('does not greet with one sent 20 minutes before (it is in the row)', async () => {
  inboxSentMinutesAgo(20)
  const { result } = renderHook(() => useInboxWatch(), { wrapper: createWrapper() })
  await waitFor(() => expect(waits).toHaveLength(1))
  expect(result.current.item).toBeUndefined()
})

it('pauses while the page is hidden and resumes when shown', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    renderHook(() => useInboxWatch(), { wrapper: createWrapper() })
    await waitFor(() => expect(waits).toHaveLength(1))
    setHidden(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(waits).toHaveLength(1)
    setHidden(false)
    await waitFor(() => expect(waits).toHaveLength(2))
  } finally {
    vi.useRealTimers()
  }
})

it('a 401 stops the loop and re-checks the session', async () => {
  let sessionChecks = 0
  server.use(
    http.get('*/api/tube/inbox/wait', () => {
      waits.push('x')
      return HttpResponse.json({ detail: 'not authenticated' }, { status: 401 })
    }),
    http.get('*/api/auth/session', () => {
      sessionChecks++
      return HttpResponse.json({ authenticated: false })
    }),
  )
  // The session query, as the auth gate holds it: the 401 makes it ask again.
  const { result } = renderHook(
    () => ({ watch: useInboxWatch(), session: useQuery({ queryKey: SESSION_KEY, queryFn: () => unwrap(api.GET('/api/auth/session')) }) }),
    { wrapper: createWrapper() },
  )
  await waitFor(() => expect(waits).toHaveLength(1))
  await waitFor(() => expect(sessionChecks).toBe(2))
  expect(result.current.watch.item).toBeUndefined()
  await new Promise((r) => setTimeout(r, 300))
  expect(waits).toHaveLength(1)
})
