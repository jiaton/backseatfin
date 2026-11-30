import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { TubeHomeScreen } from './tube-home-screen'

const card = (id: string, title: string, position: number | null = null) => ({
  id,
  title,
  channel_name: 'Example Channel',
  duration_seconds: 600,
  position_seconds: position,
  is_live: false,
})
let hidden: string[] = []
const server = setupServer(
  http.get('*/api/tube/home', () =>
    HttpResponse.json({
      continue_watching: [card('vid00000001', 'Half-watched film', 120), card('vid00000002', 'Another started one', 30)].filter((v) => !hidden.includes(v.id)),
      playlists: [{ playlist: { id: 'PLexample', title: 'car' }, videos: [card('vid00000003', 'Sent from the phone')] }],
      feed: [card('vid00000004', 'Fresh upload')],
      recommended: [],
      later: [],
    }),
  ),
  http.get('*/api/tube/inbox', () =>
    HttpResponse.json({ items: [{ video: card('vid00000005', 'Sent over from the phone'), sent_at: '2026-11-30T10:00:00Z', dismissed: true }], cursor: 7 }),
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

function show() {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <TubeHomeScreen />
    </Wrapper>,
  )
}

it('has a chip per shelf (the phone row after the playlists), in the shelves’ order, and an empty Saved shelf that says what it is for', async () => {
  show()
  const nav = await screen.findByRole('navigation', { name: 'Sections' })
  expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Continue', 'car', 'From your phone', 'New from followed', 'Saved'])
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
    'Continue watching',
    'car',
    'From your phone',
    'New from channels you follow',
    'Saved',
  ])
  expect(screen.getByText("Tap 'Watch later' on a video to keep it here")).toBeTruthy()
  // A dismissed banner's video stays in the row.
  expect(screen.getByText('Sent over from the phone')).toBeTruthy()
  // The small search: a link to the search screen, no search box on home.
  expect(screen.getByRole('link', { name: 'Search' }).getAttribute('href')).toBe('/search')
  expect(screen.queryByRole('searchbox')).toBeNull()
})

it('× takes a video off Continue watching', async () => {
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Half-watched film from Continue watching' }))
  await waitFor(() => expect(screen.queryByText('Half-watched film')).toBeNull())
  expect(hidden).toEqual(['vid00000001'])
  expect(screen.getByText('Another started one')).toBeTruthy()
})
