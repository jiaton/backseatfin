import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import type { FollowedPlaylist, GoogleStatus } from '../types'
import { FollowingCard } from './following-card'

const CONNECTED: GoogleStatus = { available: true, connected: true, channel_title: "Alex's channel", needs_reconnect: false }
const NOT_CONNECTED: GoogleStatus = { available: true, connected: false, needs_reconnect: false }
const UNAVAILABLE: GoogleStatus = { available: false, connected: false, needs_reconnect: false }

let playlists: FollowedPlaylist[] = []
let refuse: string | null = null
const puts: { id: string; enabled: boolean }[] = []
const server = setupServer(
  http.get('*/api/tube/following', () => HttpResponse.json({ channels: [{ id: 'UCw', name: 'Window Seat' }], playlists })),
  http.put('*/api/tube/playlists/:id/remove-after-play', async ({ params, request }) => {
    const { enabled } = (await request.json()) as { enabled: boolean }
    puts.push({ id: String(params.id), enabled })
    const p = playlists.find((x) => x.id === params.id)!
    if (refuse) {
      if (refuse === 'not_owned') p.owned = false // what the server now knows
      return HttpResponse.json({ detail: { reason: refuse, message: 'refused' } }, { status: 409 })
    }
    p.remove_after_play = enabled
    return HttpResponse.json(p)
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  puts.length = 0
  refuse = null
})
afterAll(() => server.close())

function show(google: GoogleStatus | undefined) {
  playlists = [
    { id: 'PLroad', title: 'Road trip', channel_name: "Alex's channel", owned: true, remove_after_play: true },
    { id: 'PLcar', title: 'Watch in the car', channel_name: "Alex's channel", owned: true, remove_after_play: false },
    { id: 'PLkids', title: 'Calm songs for kids', channel_name: 'Little Lab', owned: false, remove_after_play: false },
  ]
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <FollowingCard google={google} />
    </Wrapper>,
  )
}

const row = (title: string) => screen.getByText(title).closest('li') as HTMLElement

it('has a switch only under the playlists the Google account owns', async () => {
  show(CONNECTED)
  await screen.findByText('Road trip')
  const road = within(row('Road trip')).getByRole('switch', { name: /Remove videos after watching/ })
  expect(road.getAttribute('aria-checked')).toBe('true')
  expect(road.textContent).toContain('removed from this playlist on YouTube') // the hint when on
  const car = within(row('Watch in the car')).getByRole('switch')
  expect(car.getAttribute('aria-checked')).toBe('false')
  expect(within(row('Calm songs for kids')).queryByRole('switch')).toBeNull()
  expect(within(row('Calm songs for kids')).getByText("Not yours: can't be changed")).toBeTruthy()
  expect(screen.queryByText(/Connect Google to remove/)).toBeNull()

  fireEvent.click(car)
  await waitFor(() => expect(within(row('Watch in the car')).getByRole('switch').getAttribute('aria-checked')).toBe('true'))
  expect(puts).toEqual([{ id: 'PLcar', enabled: true }])
})

it('turns a playlist Google says is not the account’s into "not yours"', async () => {
  show(CONNECTED)
  await screen.findByText('Watch in the car')
  refuse = 'not_owned'
  fireEvent.click(within(row('Watch in the car')).getByRole('switch'))
  await waitFor(() => expect(within(row('Watch in the car')).queryByRole('switch')).toBeNull())
  expect(within(row('Watch in the car')).getByText("Not yours: can't be changed")).toBeTruthy()
})

it('points to the Google card when Google needs reconnecting', async () => {
  show(CONNECTED)
  await screen.findByText('Watch in the car')
  refuse = 'reconnect'
  fireEvent.click(within(row('Watch in the car')).getByRole('switch'))
  expect((await screen.findByRole('alert')).textContent).toBe('Google needs reconnecting first: see Google account above.')
})

it('not connected: one line on what connecting offers, no switches', async () => {
  show(NOT_CONNECTED)
  expect(await screen.findByText('Connect Google to remove watched videos from your own playlists')).toBeTruthy()
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByText("Not yours: can't be changed")).toBeNull()
})

it.each([['unavailable', UNAVAILABLE], ['not known yet', undefined]])('Google %s: nothing new', async (_, google) => {
  show(google)
  await screen.findByText('Road trip')
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByText(/Connect Google/)).toBeNull()
  expect(screen.queryByText(/Not yours/)).toBeNull()
})
