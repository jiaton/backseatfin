import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { useHideContinue, useHome } from './use-library'

const card = (id: string) => ({ id, title: `Made-up video ${id}`, channel_name: 'Example Channel', duration_seconds: 600, position_seconds: 60, is_live: false })
let hidden: string[] = []
const server = setupServer(
  http.get('*/api/tube/home', () =>
    HttpResponse.json({
      continue_watching: ['vid00000001', 'vid00000002'].filter((id) => !hidden.includes(id)).map(card),
      playlists: [],
      feed: [],
      recommended: [],
      later: [],
    }),
  ),
  http.post('*/api/tube/history/:id/hide', ({ params }) => {
    hidden.push(String(params.id))
    return new HttpResponse(null, { status: 204 })
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  hidden = []
})
afterAll(() => server.close())

it('hides a video from continue watching at once and tells the server', async () => {
  const { result } = renderHook(() => ({ home: useHome(), hide: useHideContinue() }), { wrapper: createWrapper() })
  await waitFor(() => expect(result.current.home.data?.continue_watching).toHaveLength(2))
  act(() => result.current.hide.mutate('vid00000001'))
  await waitFor(() => expect(result.current.home.data?.continue_watching.map((v) => v.id)).toEqual(['vid00000002']))
  await waitFor(() => expect(result.current.hide.isSuccess).toBe(true))
  expect(hidden).toEqual(['vid00000001'])
})

it('brings the video back when the server refuses', async () => {
  server.use(http.post('*/api/tube/history/:id/hide', () => HttpResponse.json({ detail: 'nope' }, { status: 500 })))
  const { result } = renderHook(() => ({ home: useHome(), hide: useHideContinue() }), { wrapper: createWrapper() })
  await waitFor(() => expect(result.current.home.data?.continue_watching).toHaveLength(2))
  act(() => result.current.hide.mutate('vid00000001'))
  await waitFor(() => expect(result.current.hide.isError).toBe(true))
  await waitFor(() => expect(result.current.home.data?.continue_watching).toHaveLength(2))
})
