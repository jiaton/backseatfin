import { render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { DevicesCard } from './devices-card'

const device = (id: number, name: string) => ({
  id, name, user_agent: '', created_at: '2026-11-01T00:00:00Z', last_seen_at: '2026-11-30T00:00:00Z', revoked_at: null, profile_id: 1,
})
const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json({ authenticated: true, via: 'device', device_id: 1, is_owner: true })),
  http.get('*/api/auth/devices', () => HttpResponse.json([device(1, 'Alex phone'), device(2, '')])),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterAll(() => server.close())

it('words a device that signed in without a name', async () => {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <DevicesCard />
    </Wrapper>,
  )
  expect(await screen.findByText('Browser')).toBeTruthy()
  expect(screen.getByText('Alex phone')).toBeTruthy()
  expect(screen.getByRole('button', { name: /Browser/ })).toBeTruthy()
})
