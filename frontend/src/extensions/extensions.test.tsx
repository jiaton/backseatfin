import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import App from '@/App'
import { extensionSource, RESERVED_PARAMS, startExtension } from '@/player/extension'
import { createWrapper } from '@/test/render'

// The app and the player built with the example extension (src/extensions/example).
vi.mock('virtual:bsf-extensions', () => import('./example'))

let sent: unknown[] = []
const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, via: 'device', profile_id: 1, profile_name: 'Me', is_owner: true })),
  http.get('*/api/tube/home', () => HttpResponse.json({ continue_watching: [], playlists: [], feed: [], recommended: [] })),
  http.get('*/api/inbox', () => HttpResponse.json({ items: sent, cursor: sent.length })),
  http.post('*/api/inbox/:id/dismiss', () => new HttpResponse(null, { status: 204 })),
  http.get('*/api/inbox/wait', () => new Promise<never>(() => {})),
  http.get('*/api/*', () => HttpResponse.json({ detail: 'not in this test' }, { status: 404 })),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  // jsdom has neither.
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => {
  sent = []
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
afterAll(() => server.close())

function open(path: string) {
  window.history.replaceState(null, '', path)
  const Wrapper = createWrapper()
  render(<Wrapper><App /></Wrapper>)
}

const HELLO = 'Videos from example.com'

it('home has a source switch, YouTube first, that leads to the extension and back', async () => {
  open('/')
  const pick = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Video source' })
  expect(Array.from(pick.options, (o) => o.text)).toEqual(['YouTube', 'Example Videos'])
  expect(pick.value).toBe('/')
  fireEvent.change(pick, { target: { value: '/example' } })
  expect(await screen.findByRole('heading', { name: HELLO })).toBeTruthy()
  expect(window.location.pathname).toBe('/example')
  const there = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Video source' })
  expect(there.value).toBe('/example')
  fireEvent.change(there, { target: { value: '/' } })
  expect(await screen.findByRole('link', { name: 'BackseatFin' })).toBeTruthy()
})

it('an extension screen speaks the app\'s language', async () => {
  localStorage.setItem('backseatfin:lang', 'zh')
  open('/example')
  expect(await screen.findByRole('heading', { name: '来自 example.com 的视频' })).toBeTruthy()
})

it('Settings has the extension\'s card', async () => {
  open('/settings')
  expect(await screen.findByText('Example Videos: no account needed')).toBeTruthy()
})

it('the player takes an extension\'s source by its parameter, never one of its own', () => {
  const pick = (search: string) => extensionSource(new URLSearchParams(search))?.server
  expect(pick('example=first&t=5')).toBe('Example Videos')
  expect(pick('item=5')).toBeUndefined()
  expect(pick('example=')).toBeUndefined()
  for (const param of RESERVED_PARAMS)
    expect(extensionSource(new URLSearchParams({ [param]: 'x' }), [{ param, server: 'X', load: vi.fn() }])).toBeUndefined()
})

it('plays it, with the way back in this app only', async () => {
  window.history.replaceState(null, '', '/play?example=first&back=/example')
  await startExtension(extensionSource(new URLSearchParams(window.location.search))!)
  expect(document.querySelector('car-video')).toBeTruthy()
  document.body.replaceChildren()
  // What the source refuses is said, and Back never leaves the app.
  window.history.replaceState(null, '', '/play?example=NOT-ONE&back=//evil.example.org')
  await startExtension(extensionSource(new URLSearchParams(window.location.search))!)
  expect(document.querySelector('.cm-message p')?.textContent).toBe("Couldn't load: not a video of Example Videos")
  expect(document.querySelector('.cm-message a')?.getAttribute('href')).toBe('/')
})

const now = () => new Date().toISOString()
const card = (source: string, id: string, title: string, part?: number) => ({ video: { source, id, title, part, is_live: false }, sent_at: now(), dismissed: false })

it("a sent video of the extension plays and opens through it, YouTube's as before", async () => {
  sent = [card('example', 'example:a1', 'An Example', 3), card('youtube', 'vid00000001', 'A YouTube One')]
  open('/')
  const banner = await screen.findByRole('status', { name: 'Sent from your phone' })
  expect(within(banner).getByText('Example Videos · Part 3')).toBeTruthy()
  expect(within(banner).getByRole('link', { name: 'Play' }).getAttribute('href')).toBe('/play?example=a1&back=%2F')
  expect(within(banner).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/example')
  const inRow = (name: RegExp) => screen.getAllByRole('link', { name }).find((l) => l.querySelector('h3'))!
  await waitFor(() => expect(inRow(/An Example/).getAttribute('href')).toBe('/example'))
  expect(inRow(/A YouTube One/).getAttribute('href')).toBe('/v/vid00000001')
})

it('a source this build does not know is left out of the car', async () => {
  sent = [card('unknown', 'x:1', 'From Elsewhere'), card('youtube', 'vid00000001', 'A YouTube One')]
  open('/')
  const banner = await screen.findByRole('status', { name: 'Sent from your phone' })
  expect(within(banner).getByRole('heading', { name: 'A YouTube One' })).toBeTruthy()
  expect(screen.queryByText('From Elsewhere')).toBeNull()
})
