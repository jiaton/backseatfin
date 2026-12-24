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
    }),
  ),
  http.get('*/api/inbox', () =>
    HttpResponse.json({ items: [{ video: { source: 'youtube', ...card('vid00000005', 'Sent over from the phone') }, sent_at: '2026-11-30T10:00:00Z', dismissed: true }], cursor: 7 }),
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

it('has a chip per shelf (the phone row after the playlists), in the shelves’ order', async () => {
  show()
  const nav = await screen.findByRole('navigation', { name: 'Sections' })
  expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(['Continue', 'car', 'From your phone', 'New from followed'])
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
    'Continue watching',
    'car',
    'From your phone',
    'New from channels you follow',
  ])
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

const shelf = (id: string, title: string | null, over: object = {}) => ({ playlist: { id, title }, videos: [], is_private: true, ...over })

it('a private playlist has a badge, and says what it needs from Google, also with no videos', async () => {
  server.use(
    http.get('*/api/tube/home', () =>
      HttpResponse.json({
        continue_watching: [],
        feed: [],
        recommended: [],
        playlists: [
          shelf('PLcar', 'For the car', { videos: [card('vid00000006', 'Coastal drive')] }),
          shelf('PLre', 'Rainy day', { needs_google: 'reconnect', videos: [card('vid00000007', 'Old trains')] }),
          shelf('PLgone', null, { needs_google: 'connect' }),
          shelf('PLother', 'Shared list', { needs_google: 'not_in_account' }),
          shelf('PLpublic', 'Public list', { is_private: false, videos: [card('vid00000008', 'Harbour walk')] }),
          shelf('PLempty', 'Empty list'),
        ],
      }),
    ),
    http.get('*/api/inbox', () => HttpResponse.json({ items: [], cursor: 0 })),
  )
  show()
  const region = (name: string) => within(screen.getByRole('region', { name }))
  await screen.findByRole('region', { name: 'For the car' })
  expect(region('For the car').getByText('Private')).toBeTruthy()
  expect(region('For the car').queryByRole('link', { name: /Google/ })).toBeNull()
  expect(region('Public list').queryByText('Private')).toBeNull()
  for (const [name, text] of [
    ['Rainy day', /^Reconnect Google to update this playlist/],
    ['Private playlist', /^Connect Google to update this playlist/],
    ['Shared list', /^No longer in your Google account/],
  ] as const) {
    expect(region(name).getByRole('link', { name: text }).getAttribute('href')).toBe('/settings#google')
  }
  expect(region('Private playlist').getByText('No videos to show right now')).toBeTruthy()
  expect(region('Rainy day').getByText('Old trains')).toBeTruthy()
  // An empty one that needs nothing stays hidden, as before.
  expect(screen.queryByText('Empty list')).toBeNull()
  expect(within(screen.getByRole('navigation', { name: 'Sections' })).getByRole('link', { name: 'Private playlist' })).toBeTruthy()
})
