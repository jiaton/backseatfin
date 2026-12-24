import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { UNDO_MS } from '@/components/removal/undo-toast'
import { createWrapper } from '@/test/render'

import { TubeVideoScreen } from './tube-video-screen'

const VIDEO = { id: 'aqz-KE-bpKQ', title: 'Rebuilding a Camper Van', channel_id: null, channel_name: 'Slow Road Garage', duration_seconds: 2710, is_live: false }
const removal = (state: string) => ({
  id: 7, playlist_id: 'PLroad', playlist_title: 'Road trip', video_id: VIDEO.id, auto: false, state, last_error: null, created_at: '2026-12-01T10:00:00Z',
})
let owned = true
let refuse: { status: number; reason: string } | null = null
const calls: string[] = []
const server = setupServer(
  http.get('*/api/auth/session', () =>
    HttpResponse.json({ authenticated: true, via: 'device', device_id: 1, profile_id: 1, profile_name: 'Alex', is_owner: true }),
  ),
  http.get('*/api/tube/videos/:id', ({ request }) => {
    const list = new URL(request.url).searchParams.get('list')
    calls.push(`video list=${list}`)
    return HttpResponse.json({
      video: VIDEO, description: '', chapters: [], captions: [], finished: false, following: false,
      list_owned: owned && list === 'playlist:PLroad', list_remove_after_play: false,
    })
  }),
  http.get('*/api/tube/following', () =>
    HttpResponse.json({ channels: [], playlists: [{ id: 'PLroad', title: 'Road trip', owned: true, remove_after_play: false }] }),
  ),
  http.delete('*/api/tube/playlists/:pid/items/:vid', ({ params }) => {
    calls.push(`remove ${params.pid} ${params.vid}`)
    if (refuse) return HttpResponse.json({ detail: { reason: refuse.reason, message: 'refused' } }, { status: refuse.status })
    return HttpResponse.json(removal('done'))
  }),
  http.post('*/api/tube/removals/:id/undo', ({ params }) => {
    calls.push(`undo ${params.id}`)
    return HttpResponse.json(removal('undone'))
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  calls.length = 0
  owned = true
  refuse = null
  vi.useRealTimers()
})
afterAll(() => server.close())

function show(list?: string) {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <TubeVideoScreen id={VIDEO.id} list={list} />
    </Wrapper>,
  )
}

it('offers "Remove from <playlist>" only from one of the profile’s own playlists', async () => {
  owned = false
  show('playlist:PLroad')
  await screen.findByRole('heading', { name: VIDEO.title })
  expect(screen.queryByRole('button', { name: /Remove from/ })).toBeNull()
  expect(calls).toContain('video list=playlist:PLroad')
})

it('asks first, removes, then offers Undo for a few seconds', async () => {
  show('playlist:PLroad')
  fireEvent.click(await screen.findByRole('button', { name: 'Remove from Road trip' }))
  const sheet = screen.getByRole('dialog', { name: 'Remove from Road trip?' })
  expect(sheet.textContent).toContain('“Rebuilding a Camper Van” is removed from the playlist on YouTube too.')
  expect(calls.filter((c) => c.startsWith('remove'))).toEqual([]) // nothing before the confirm
  fireEvent.click(within(sheet).getByRole('button', { name: 'Remove' }))
  const toast = await screen.findByRole('status')
  expect(toast.textContent).toContain('Removed from Road trip')
  expect(calls).toContain(`remove PLroad ${VIDEO.id}`)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Remove from Road trip' })).toBeNull()

  fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }))
  await waitFor(() => expect(calls).toContain('undo 7'))
  expect(await screen.findByRole('button', { name: 'Remove from Road trip' })).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
})

it('the Undo goes away after a few seconds; the video stays removed', async () => {
  show('playlist:PLroad')
  fireEvent.click(await screen.findByRole('button', { name: 'Remove from Road trip' }))
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
  await screen.findByRole('status')
  act(() => vi.advanceTimersByTime(UNDO_MS + 10))
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Remove from Road trip' })).toBeNull()
})

it.each([
  [409, 'not_owned', "This playlist isn't your Google account's: it can't be changed.", false],
  [409, 'reconnect', 'Google needs reconnecting: open Settings → Google account.', true],
  [409, 'not_connected', 'Connect Google in Settings first.', true],
  [409, 'not_found', "It's no longer in this playlist.", false],
  [503, 'quota', "Google's daily limit for changes is used up. Try again tomorrow.", false],
  [503, 'unavailable', "Couldn't reach Google. Try again in a moment.", false],
])('a %i %s is worded, and nothing is removed', async (status, reason, text, settings) => {
  refuse = { status, reason }
  show('playlist:PLroad')
  fireEvent.click(await screen.findByRole('button', { name: 'Remove from Road trip' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain(text)
  expect(Boolean(within(alert).queryByRole('link', { name: 'Open Settings' }))).toBe(settings)
  expect(screen.queryByRole('status')).toBeNull()
})

it.each([
  ['the connection drops', () => HttpResponse.error()],
  ['the proxy gives up', () => new HttpResponse('Gateway Timeout', { status: 504 })],
])('%s: the video may be gone, or back; its page is read again, and that Undo is over', async (_, noAnswer) => {
  const pageReads = () => calls.filter((c) => c.startsWith('video')).length
  const removeIt = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Remove from Road trip' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
  }
  server.use(
    http.delete('*/api/tube/playlists/:pid/items/:vid', noAnswer, { once: true }),
    http.post('*/api/tube/removals/:id/undo', noAnswer, { once: true }),
  )
  show('playlist:PLroad')
  await removeIt()
  expect((await screen.findByRole('alert')).textContent).toBe('No answer came from the server: the video may have been removed.')
  await waitFor(() => expect(pageReads()).toBe(2))
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()

  await removeIt()
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  expect((await screen.findByRole('alert')).textContent).toBe('No answer came from the server: the video may be back in the playlist.')
  await waitFor(() => expect(pageReads()).toBe(3))
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})

it('a private playlist whose name is gone is called "Private playlist"', async () => {
  server.use(
    http.get('*/api/tube/following', () =>
      HttpResponse.json({ channels: [], playlists: [{ id: 'PLroad', title: null, owned: true, remove_after_play: false }] }),
    ),
    http.delete('*/api/tube/playlists/:pid/items/:vid', () => HttpResponse.json({ ...removal('done'), playlist_title: null })),
  )
  show('playlist:PLroad')
  fireEvent.click(await screen.findByRole('button', { name: 'Remove from Private playlist' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
  expect((await screen.findByRole('status')).textContent).toContain('Removed from Private playlist')
})

it.each([
  ['en', 'YouTube blocked the server for a moment. Try again in a minute.', 'Retry'],
  ['zh', 'YouTube 暂时拦截了服务器，请一分钟后再试。', '重试'],
])('YouTube blocked the server (%s): says so, and Retry loads the video', async (lang, text, retry) => {
  const saved = vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(lang)
  let tries = 0
  server.use(
    http.get('*/api/tube/videos/:id', () => {
      tries++
      // once blocked, then the handler above answers
      return tries === 1 ? HttpResponse.json({ detail: { reason: 'youtube_blocked', message: 'bot check' } }, { status: 503 }) : undefined
    }),
  )
  show()
  expect((await screen.findByRole('alert')).textContent).toContain(text)
  expect(tries).toBe(1)
  fireEvent.click(screen.getByRole('button', { name: retry }))
  await screen.findByRole('heading', { name: VIDEO.title })
  expect(screen.queryByText(text)).toBeNull()
  expect(tries).toBe(2)
  saved.mockRestore()
})
