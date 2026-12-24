import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { tubeTranslator } from '../lib/strings'
import { sendErrorKey, useDismissInbox, useInbox, useSendToCar } from './use-inbox'

const card = (id: string) => ({ source: 'youtube', id, title: `Made-up ${id}`, channel_name: 'Example Channel', duration_seconds: 300, is_live: false })
let items: { video: ReturnType<typeof card>; sent_at: string; dismissed: boolean }[] = []
const dismissed: string[] = []
const server = setupServer(
  http.get('*/api/inbox', () => HttpResponse.json({ items, cursor: items.length })),
  http.post('*/api/inbox/send', async ({ request }) => {
    const { url } = (await request.json()) as { url: string }
    if (url.includes('/playlist')) return HttpResponse.json({ detail: { reason: 'not_video', message: 'only a video can be sent to the car, not a playlist' } }, { status: 422 })
    if (!url.includes('youtu')) return HttpResponse.json({ detail: { reason: 'no_link', message: 'no video link in that' } }, { status: 422 })
    const item = { video: card('vid00000001'), sent_at: '2026-11-30T10:00:00Z', dismissed: false }
    items = [item, ...items]
    return HttpResponse.json(item)
  }),
  http.post('*/api/inbox/:id/dismiss', ({ params }) => {
    dismissed.push(String(params.id))
    return new HttpResponse(null, { status: 204 })
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  items = []
  dismissed.length = 0
})
afterAll(() => server.close())

it('sends a video and the inbox shows it', async () => {
  const { result } = renderHook(() => ({ inbox: useInbox(), send: useSendToCar() }), { wrapper: createWrapper() })
  await waitFor(() => expect(result.current.inbox.data?.items).toEqual([]))
  await act(() => result.current.send.mutateAsync('A Made-up Film https://youtu.be/vid00000001'))
  await waitFor(() => expect(result.current.inbox.data?.items.map((i) => i.video.id)).toEqual(['vid00000001']))
})

it("words the server's two refusals in the viewer's language", async () => {
  const { result } = renderHook(() => useSendToCar(), { wrapper: createWrapper() })
  const zh = tubeTranslator('zh')
  await act(() => result.current.mutateAsync('https://www.youtube.com/playlist?list=PLexample').catch(() => {}))
  await waitFor(() => expect(result.current.isError).toBe(true))
  expect(sendErrorKey(result.current.error)).toBe('sendOnlyVideo')
  expect(zh(sendErrorKey(result.current.error)!)).toBe('只能发送视频，不能发送频道或播放列表。')
  await act(() => result.current.mutateAsync('nothing to see').catch(() => {}))
  await waitFor(() => expect(sendErrorKey(result.current.error)).toBe('sendNoLink'))
  expect(sendErrorKey(new Error('offline'))).toBeNull()
})

it('dismissing marks the video seen but keeps it in the row', async () => {
  items = [{ video: card('vid00000002'), sent_at: '2026-11-30T10:00:00Z', dismissed: false }]
  const { result } = renderHook(() => ({ inbox: useInbox(), dismiss: useDismissInbox() }), { wrapper: createWrapper() })
  await waitFor(() => expect(result.current.inbox.data?.items).toHaveLength(1))
  await act(() => result.current.dismiss.mutateAsync('vid00000002'))
  expect(dismissed).toEqual(['vid00000002'])
  await waitFor(() => expect(result.current.inbox.data?.items[0].dismissed).toBe(true))
})
