import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { SettingsButton } from './settings-button'

let session: object = {}
let asked = 0
const server = setupServer(
  http.get('*/api/auth/session', () => {
    asked++
    return HttpResponse.json(session)
  }),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  asked = 0
})
afterAll(() => server.close())

function show() {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <SettingsButton />
    </Wrapper>,
  )
}

it('shows a friend’s initial (whose car this is)', async () => {
  session = { authenticated: true, via: 'device', device_id: 4, profile_id: 2, profile_name: 'Sam', is_owner: false }
  show()
  const link = await screen.findByRole('link', { name: 'Settings · Sam’s profile' }, { timeout: 5000 })
  expect(link.textContent).toBe('S')
  expect(link.getAttribute('href')).toBe('/settings')
})

it('keeps the plain gear on the owner’s profile', async () => {
  session = { authenticated: true, via: 'device', device_id: 1, profile_id: 1, profile_name: 'Alex', is_owner: true }
  show()
  await waitFor(() => expect(asked).toBe(1), { timeout: 5000 })
  await new Promise((r) => setTimeout(r, 0)) // let the answer render
  const link = screen.getByRole('link', { name: 'Settings' })
  expect(link.textContent).toBe('')
})
