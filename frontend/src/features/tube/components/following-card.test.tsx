import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import type { FollowedPlaylist, GoogleStatus, OwnPlaylist } from '../types'
import { FollowingCard } from './following-card'

const CONNECTED: GoogleStatus = { available: true, connected: true, channel_title: "Alex's channel", needs_reconnect: false }
const RECONNECT: GoogleStatus = { ...CONNECTED, needs_reconnect: true }
const NOT_CONNECTED: GoogleStatus = { available: true, connected: false, needs_reconnect: false }
const UNAVAILABLE: GoogleStatus = { available: false, connected: false, needs_reconnect: false }

const followed = (id: string, title: string | null, over: Partial<FollowedPlaylist> = {}): FollowedPlaylist => ({
  id, title, owned: false, remove_after_play: false, ...over,
})
const mine = (playlist_id: string, title: string | null, over: Partial<OwnPlaylist> = {}): OwnPlaylist => ({
  playlist_id, title: title!, privacy: 'private', item_count: 6, following: false, remove_after_play: false, ...over,
})
const refusal = (reason: string, status = ['quota', 'unavailable'].includes(reason) ? 503 : 409) =>
  HttpResponse.json({ detail: { reason, message: 'refused' } }, { status })

let playlists: FollowedPlaylist[] = []
let own: OwnPlaylist[] = []
const calls: string[] = []
const server = setupServer(
  http.get('*/api/tube/following', () => HttpResponse.json({ channels: [{ id: 'UCw', name: 'Window Seat' }], playlists })),
  // As the server: followed first, then YouTube's order.
  http.get('*/api/google/playlists', () => {
    calls.push('own')
    return HttpResponse.json([...own.filter((p) => p.following), ...own.filter((p) => !p.following)])
  }),
  http.put('*/api/tube/playlists/:id/follow', ({ params }) => {
    calls.push(`follow ${params.id}`)
    const p = own.find((x) => x.playlist_id === params.id)!
    p.following = true
    playlists.push(followed(p.playlist_id, p.title, { owned: true }))
    return HttpResponse.json({ id: p.playlist_id, title: p.title })
  }),
  http.delete('*/api/tube/playlists/:id/follow', ({ params }) => {
    calls.push(`unfollow ${params.id}`)
    const p = own.find((x) => x.playlist_id === params.id)
    if (p) p.following = false
    playlists = playlists.filter((x) => x.id !== params.id)
    return new HttpResponse(null, { status: 204 })
  }),
  http.put('*/api/tube/playlists/:id/remove-after-play', async ({ params, request }) => {
    const { enabled } = (await request.json()) as { enabled: boolean }
    calls.push(`switch ${params.id} ${enabled}`)
    own.find((x) => x.playlist_id === params.id)!.remove_after_play = enabled
    return HttpResponse.json(followed(String(params.id), 'x', { owned: true, remove_after_play: enabled }))
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  playlists = [
    followed('PLroad', 'Road trip', { owned: true, remove_after_play: true }),
    followed('PLcar', 'For the car', { owned: true }),
    followed('PLkids', 'Calm songs for kids', { channel_name: 'Little Lab' }),
  ]
  own = [
    mine('PLideas', 'Ideas', { item_count: 0 }),
    mine('PLroad', 'Road trip', { privacy: 'public', item_count: 14, following: true, remove_after_play: true }),
    mine('PLcar', 'For the car', { following: true }),
    mine('PLsongs', 'Songs', { privacy: 'unlisted', item_count: 23 }),
  ]
})
afterEach(() => {
  server.resetHandlers()
  calls.length = 0
  localStorage.clear()
})
afterAll(() => server.close())

function show(google: GoogleStatus | undefined) {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <FollowingCard google={google} />
    </Wrapper>,
  )
}

const row = (title: string) => screen.getByText(title).closest('li') as HTMLElement
const picker = () => screen.findByRole('region', { name: 'Your playlists' })
const pickerRows = async () => {
  const section = await picker()
  await within(section).findAllByRole('listitem')
  return within(section).getAllByRole('listitem').map((li) => li.textContent)
}

it('lists the own playlists once each, followed first, with badge, count and switch', async () => {
  show(CONNECTED)
  expect(await pickerRows()).toEqual([
    'Road tripPublic14 videosFollowingRemove videos after watchingWatched to the end → removed from this playlist on YouTube',
    'For the carPrivate6 videosFollowingRemove videos after watching',
    'IdeasPrivateNo videosFollow',
    'SongsUnlisted23 videosFollow',
  ])
  // Below: only what isn't listed above.
  await screen.findByText('Window Seat')
  expect(screen.getAllByText('Road trip')).toHaveLength(1)
  expect(screen.getAllByText('For the car')).toHaveLength(1)
  expect(within(row('Calm songs for kids')).getByText("Not yours: can't be changed")).toBeTruthy()
  expect(within(row('Calm songs for kids')).queryByRole('switch')).toBeNull()
  expect(screen.queryByText(/Connect Google/)).toBeNull()
  expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull()
})

it('shows 5, and all of them on a tap', async () => {
  own = Array.from({ length: 12 }, (_, i) => mine(`PL${i}`, `List ${i}`))
  show(CONNECTED)
  expect(await pickerRows()).toHaveLength(5)
  fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }))
  expect(await pickerRows()).toHaveLength(12)
  expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull()
})

it('follows and unfollows with a tap; the rows stay where they are', async () => {
  show(CONNECTED)
  await pickerRows()
  fireEvent.click(within(row('Songs')).getByRole('button', { name: 'Follow' }))
  await waitFor(() => expect(within(row('Songs')).getByRole('button', { name: 'Following' })).toBeTruthy())
  expect(within(row('Songs')).getByRole('switch')).toBeTruthy() // its switch appears with it
  expect(screen.getAllByText('Songs')).toHaveLength(1)
  fireEvent.click(within(row('Road trip')).getByRole('button', { name: 'Following' }))
  await waitFor(() => expect(within(row('Road trip')).getByRole('button', { name: 'Follow' })).toBeTruthy())
  expect(within(row('Road trip')).queryByRole('switch')).toBeNull()
  expect(calls.filter((c) => c !== 'own')).toEqual(['follow PLsongs', 'unfollow PLroad'])
  expect((await pickerRows()).map((r) => r?.slice(0, 5))).toEqual(['Road ', 'For t', 'Ideas', 'Songs'])
})

it('switches "Remove videos after watching" in the own playlist’s row', async () => {
  show(CONNECTED)
  await pickerRows()
  const toggle = () => within(row('For the car')).getByRole('switch', { name: /Remove videos after watching/ })
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle())
  await waitFor(() => expect(calls).toContain('switch PLcar true'))
  await waitFor(() => expect(toggle().hasAttribute('disabled')).toBe(false))
  expect(toggle().getAttribute('aria-checked')).toBe('true') // answered, and still on
})

it('points to the Google card when the switch needs Google reconnected', async () => {
  server.use(http.put('*/api/tube/playlists/:id/remove-after-play', () => refusal('reconnect')))
  show(CONNECTED)
  await pickerRows()
  fireEvent.click(within(row('For the car')).getByRole('switch'))
  expect((await screen.findByRole('alert')).textContent).toBe('Google needs reconnecting first: see Google account above.')
})

it.each([
  ['reconnect', 'Reconnect Google to see your playlists', true],
  ['not_connected', 'Connect Google in Settings first.', true],
  ['quota', 'Google is busy. Try again later.', false],
  ['unavailable', 'Google is busy. Try again later.', false],
])('the list refused (%s): says why, and the followed own ones are listed below', async (reason, text, link) => {
  server.use(http.get('*/api/google/playlists', () => refusal(reason)))
  playlists[1].owned = false // the server has no cached answer for it
  show(CONNECTED)
  const alert = await within(await picker()).findByRole('alert')
  expect(alert.textContent).toBe(text)
  expect(within(alert).queryByRole('link')?.getAttribute('href')).toBe(link ? '/settings#google' : undefined)
  await screen.findByText('Road trip')
  expect(within(row('Road trip')).getByRole('switch')).toBeTruthy()
  // Google couldn't say whose this one is either: never "not yours" on a guess.
  expect(within(row('For the car')).queryByRole('switch')).toBeNull()
  expect(screen.queryByText(/Not yours/)).toBeNull()
})

it.each([
  [() => refusal('quota'), 'Google is busy. Try again later.'],
  [() => refusal('reconnect'), 'Reconnect Google to see your playlists'],
  [() => HttpResponse.json({ detail: 'no such playlist' }, { status: 404 }), "Couldn't change the playlist: no such playlist"],
])('a follow that fails says why in its row (%#)', async (answer, text) => {
  server.use(http.put('*/api/tube/playlists/:id/follow', answer))
  show(CONNECTED)
  await pickerRows()
  fireEvent.click(within(row('Songs')).getByRole('button', { name: 'Follow' }))
  expect((await within(row('Songs')).findByRole('alert')).textContent).toBe(text)
  expect(within(row('Songs')).getByRole('button', { name: 'Follow' })).toBeTruthy()
})

it.each([
  ['Google set up', CONNECTED, /only public or unlisted.*“Your playlists”.*\(it is private\)/],
  ['Google not set up', UNAVAILABLE, /only public or unlisted playlists can be followed\. \(it is private\)/],
])('a pasted link YouTube doesn’t show, %s', async (_, google, text) => {
  server.use(
    http.get('*/api/tube/link', () => HttpResponse.json({ kind: 'playlist', id: 'PLx' })),
    http.put('*/api/tube/playlists/:id/follow', () => HttpResponse.json({ detail: 'it is private' }, { status: 404 })),
  )
  show(google)
  fireEvent.change(await screen.findByLabelText('Add a playlist or channel'), { target: { value: 'https://youtube.com/playlist?list=PLx' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(text)
})

it('reconnect needed: one line instead of the list, nothing asked, nobody’s playlist called not yours', async () => {
  playlists = [followed('PLcar', 'For the car', { needs_google: 'reconnect' }), followed('PLroad', 'Road trip')]
  show(RECONNECT)
  const link = within(await picker()).getByRole('link', { name: 'Reconnect Google to see your playlists' })
  expect(link.getAttribute('href')).toBe('/settings#google')
  await screen.findByText('Road trip')
  expect(within(row('For the car')).getByRole('link', { name: 'Reconnect Google to update this playlist' })).toBeTruthy()
  expect(screen.queryByText(/Not yours/)).toBeNull()
  expect(calls).toEqual([])
})

it('not connected: one line on what connecting offers, and what followed private ones need', async () => {
  playlists = [followed('PLcar', null, { needs_google: 'connect' }), followed('PLgone', 'Old list', { needs_google: 'not_in_account' })]
  show(NOT_CONNECTED)
  const hint = await screen.findByRole('link', { name: 'Connect Google to pick your own playlists, private ones too, and remove watched videos from them' })
  expect(hint.getAttribute('href')).toBe('/settings#google')
  await screen.findByText('Private playlist') // no name until Google can be asked again
  const needs = within(row('Private playlist')).getByRole('link', { name: 'Connect Google to update this playlist' })
  expect(needs.getAttribute('href')).toBe('/settings#google')
  expect(within(row('Old list')).getByRole('link', { name: /No longer in your Google account/ })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Your playlists' })).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByText(/Not yours/)).toBeNull()
  expect(calls).toEqual([])
})

it.each([['unavailable', UNAVAILABLE], ['not known yet', undefined]])('Google %s: nothing new', async (_, google) => {
  show(google)
  await screen.findByText('Road trip')
  expect(screen.queryByRole('switch')).toBeNull()
  expect(screen.queryByText(/Connect Google|Your playlists|Not yours/)).toBeNull()
  expect(calls).toEqual([])
})

it('uses YouTube’s own words for who can see a playlist in Chinese, and for one without a name', async () => {
  localStorage.setItem('backseatfin:lang', 'zh')
  own.push(mine('PLnameless', null))
  show(CONNECTED)
  await screen.findByText('Road trip')
  expect(within(row('For the car')).getByText('私享')).toBeTruthy()
  expect(within(row('Songs')).getByText('不公开列出')).toBeTruthy()
  expect(within(row('Road trip')).getByText('公开')).toBeTruthy()
  expect(screen.getByText('私享播放列表')).toBeTruthy()
})
