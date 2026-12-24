import { fireEvent, render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import App from '@/App'
import { extensionSource, RESERVED_PARAMS, startExtension } from '@/player/extension'
import { createWrapper } from '@/test/render'

// The app and the player built with the example extension (src/extensions/example).
vi.mock('virtual:bsf-extensions', () => import('./example'))

const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, via: 'device', profile_id: 1, profile_name: 'Me', is_owner: true })),
  http.get('*/api/tube/home', () => HttpResponse.json({ continue_watching: [], playlists: [], feed: [], recommended: [] })),
  http.get('*/api/tube/inbox', () => HttpResponse.json({ items: [], cursor: 0 })),
  http.get('*/api/tube/inbox/wait', () => new Promise<never>(() => {})),
  http.get('*/api/*', () => HttpResponse.json({ detail: 'not in this test' }, { status: 404 })),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
beforeEach(() => {
  // jsdom has neither.
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => {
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
