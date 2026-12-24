import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { AdminScreen } from '@/screens/admin-screen'
import { createWrapper } from '@/test/render'

vi.mock('virtual:bsf-extensions', () => ({
  sources: [],
  routes: [],
  settingsCards: [
    { id: 'slow', load: () => new Promise(() => {}) },
    { id: 'quick', load: async () => ({ default: () => <p>The quick card</p> }) },
  ],
  playerSources: [],
}))

const server = setupServer(http.all('*/api/*', () => new HttpResponse(null, { status: 404 })))
beforeAll(() => server.listen())
afterAll(() => server.close())

// Regression: Settings stayed blank until every card had loaded.
it('a card that never loads holds up neither Settings nor the other cards', async () => {
  render(<AdminScreen />, { wrapper: createWrapper() })
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Privacy' })).toBeTruthy()
  expect(await screen.findByText('The quick card')).toBeTruthy()
})
