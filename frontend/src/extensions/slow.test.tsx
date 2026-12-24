import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import App from '@/App'
import { AdminScreen } from '@/screens/admin-screen'
import { createWrapper } from '@/test/render'

const never = vi.hoisted(() => () => new Promise<never>(() => {}))
vi.mock('virtual:bsf-extensions', () => ({
  sources: [],
  routes: [{ match: (path: string) => path === '/slow', load: never }],
  settingsCards: [
    { id: 'slow', load: never },
    { id: 'quick', load: async () => ({ default: () => <p>The quick card</p> }) },
  ],
  playerSources: [],
}))

const video = { source: 'youtube', id: 'vid00000001', title: 'Sent One', is_live: false }
const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, via: 'device', profile_id: 1, profile_name: 'Me', is_owner: true })),
  http.get('*/api/inbox', () => HttpResponse.json({ items: [{ video, sent_at: new Date().toISOString(), dismissed: false }], cursor: 1 })),
  http.get('*/api/inbox/wait', never),
  http.all('*/api/*', () => new HttpResponse(null, { status: 404 })),
)
beforeAll(() => server.listen())
beforeEach(() => {
  // jsdom has neither.
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => vi.unstubAllGlobals())
afterAll(() => server.close())

function open(path: string) {
  window.history.replaceState(null, '', path)
  render(<App />, { wrapper: createWrapper() })
}

// Regression: Settings stayed blank until every card had loaded.
it('a card that never loads holds up neither Settings nor the other cards', async () => {
  render(<AdminScreen />, { wrapper: createWrapper() })
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Privacy' })).toBeTruthy()
  expect(await screen.findByText('The quick card')).toBeTruthy()
})

// Regression: the banner waited for the screen.
it('a screen that never loads does not hold up the banner for a video sent from the phone', async () => {
  open('/slow')
  expect(await screen.findByRole('status', { name: 'Sent from your phone' })).toBeTruthy()
})

it.each([
  ['/settings', 'heading', 'Settings'],
  ['/send', 'textbox', undefined],
  ['/pair', 'main', undefined],
  ['/switch', 'main', undefined],
  ['/join', 'main', undefined],
])('%s has no banner', async (path, role, name) => {
  open(path)
  await screen.findByRole(role, { name })
  await new Promise((r) => setTimeout(r, 50))
  expect(screen.queryByRole('status', { name: 'Sent from your phone' })).toBeNull()
})
