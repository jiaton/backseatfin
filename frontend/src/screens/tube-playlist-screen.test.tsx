import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { TubePlaylistScreen } from './tube-playlist-screen'

const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, profile_name: 'Alex', is_owner: true })),
  http.get('*/api/tube/playlists/:id', () => HttpResponse.json({ playlist: { id: 'PLcar', title: null, video_count: 0 }, videos: [], following: true })),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterAll(() => server.close())

it('a private playlist whose name is gone is called "Private playlist"', async () => {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <TubePlaylistScreen id="PLcar" />
    </Wrapper>,
  )
  expect(await screen.findByRole('heading', { level: 1, name: 'Private playlist' })).toBeTruthy()
})
