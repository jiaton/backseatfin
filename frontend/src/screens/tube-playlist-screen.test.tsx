import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

import { useFollowing } from '@/features/tube/api/use-library'
import { createWrapper } from '@/test/render'

import { TubePlaylistScreen } from './tube-playlist-screen'

const VIDEO = { id: 'vid00000001', title: 'Coastal drive', is_live: false }
let title: string | null
let following: boolean
const calls: string[] = []
// A private playlist, as the server treats one: its page is only there while it's followed.
const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, profile_name: 'Alex', is_owner: true })),
  http.get('*/api/tube/following', () => {
    calls.push('following')
    return HttpResponse.json({ channels: [], playlists: [] })
  }),
  http.get('*/api/tube/playlists/:id', () => {
    calls.push('page')
    if (!following) return HttpResponse.json({ detail: 'This playlist is private' }, { status: 404 })
    return HttpResponse.json({ playlist: { id: 'PLcar', title, video_count: 1 }, videos: [VIDEO], following })
  }),
  http.delete('*/api/tube/playlists/:id/follow', () => {
    following = false
    return new HttpResponse(null, { status: 204 })
  }),
  http.put('*/api/tube/playlists/:id/follow', () => {
    following = true
    return HttpResponse.json({ id: 'PLcar', title })
  }),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  title = 'For the car'
  following = true
  calls.length = 0
})
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

/** Something else on screen that shows what's followed: it's read again after a change. */
function Following() {
  useFollowing()
  return null
}

function show() {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <TubePlaylistScreen id="PLcar" />
      <Following />
    </Wrapper>,
  )
}

it('a private playlist whose name is gone is called "Private playlist"', async () => {
  title = null
  show()
  expect(await screen.findByRole('heading', { level: 1, name: 'Private playlist' })).toBeTruthy()
})

it('unfollowing a private playlist keeps its page, with the button to follow it again', async () => {
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'On home' }))
  const again = await screen.findByRole('button', { name: 'Show on home' })
  await waitFor(() => expect(again.hasAttribute('disabled')).toBe(false)) // everything is read again by now
  expect(calls.filter((c) => c === 'following')).toHaveLength(2)
  expect(calls.filter((c) => c === 'page')).toHaveLength(1)
  expect(screen.getByRole('heading', { level: 1, name: 'For the car' })).toBeTruthy()
  expect(screen.getByText('Coastal drive')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.click(again)
  expect(await screen.findByRole('button', { name: 'On home' })).toBeTruthy()
})

it('a follow that fails says why', async () => {
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'On home' }))
  const follow = await screen.findByRole('button', { name: 'Show on home' })
  await waitFor(() => expect(follow.hasAttribute('disabled')).toBe(false))
  server.use(
    http.put('*/api/tube/playlists/:id/follow', () => HttpResponse.json({ detail: { reason: 'quota', message: 'x' } }, { status: 503 })),
  )
  fireEvent.click(follow)
  expect((await screen.findByRole('alert')).textContent).toBe('Google is busy. Try again later.')
  expect(screen.getByRole('button', { name: 'Show on home' })).toBeTruthy()
})
