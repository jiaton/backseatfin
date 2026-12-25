import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { MembersCard } from '@/features/auth/components/members-card'
import { GoogleMemberLine } from '@/features/google/components/google-member'
import { createWrapper } from '@/test/render'

import { MemberScreen } from './member-screen'

const at = '2026-11-20T10:00:00Z'
type Account = { profile_id: number; available: boolean; connected: boolean; channel_title: string | null; needs_reconnect: boolean; connected_at: string | null }
let available = true
let accounts: Account[] = []
const calls: string[] = []
const server = setupServer(
  http.get('*/api/auth/session', () =>
    HttpResponse.json({ authenticated: true, via: 'device', device_id: 1, profile_id: 1, profile_name: 'Alex', is_owner: true }),
  ),
  http.get('*/api/profiles', () =>
    HttpResponse.json([
      { id: 1, name: 'Alex', is_owner: true, created_at: at, invite_expires_at: null },
      { id: 2, name: 'Sam', is_owner: false, created_at: at, invite_expires_at: null },
      { id: 3, name: 'Jo', is_owner: false, created_at: at, invite_expires_at: null },
      { id: 4, name: 'Kim', is_owner: false, created_at: at, invite_expires_at: null },
    ]),
  ),
  http.get('*/api/auth/devices', () => HttpResponse.json([])),
  http.get('*/api/telegram/status', () => HttpResponse.json({ available: false, connected: false })),
  http.get('*/api/google/status', () => HttpResponse.json({ available, connected: false, needs_reconnect: false })),
  http.get('*/api/google/accounts', () => {
    calls.push('accounts')
    return available ? HttpResponse.json(accounts) : new HttpResponse(null, { status: 404 })
  }),
  http.delete('*/api/profiles/:id/google', ({ params }) => {
    calls.push(`disconnect ${params.id}`)
    accounts = accounts.map((a) => (a.profile_id === Number(params.id) ? { ...a, connected: false, channel_title: null, connected_at: null } : a))
    return new HttpResponse(null, { status: 204 })
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  calls.length = 0
  available = true
})
afterAll(() => server.close())

function reset() {
  const base = { available: true, needs_reconnect: false }
  accounts = [
    { ...base, profile_id: 1, connected: true, channel_title: "Alex's channel", connected_at: at },
    { ...base, profile_id: 2, connected: true, channel_title: "Sam's channel", connected_at: at },
    { ...base, profile_id: 3, connected: false, channel_title: null, connected_at: null },
    { ...base, profile_id: 4, connected: true, channel_title: "Kim's channel", connected_at: at, needs_reconnect: true },
  ]
}

function show(ui: React.ReactNode) {
  reset()
  const Wrapper = createWrapper()
  render(<Wrapper>{ui}</Wrapper>)
}

const members = <MembersCard extra={(id) => <GoogleMemberLine profileId={id} />} />

it('Members: each profile’s Google line, needing a reconnect in the warning colour', async () => {
  show(members)
  const sam = await screen.findByRole('link', { name: /Sam/ })
  await waitFor(() => expect(sam.textContent).toContain("Connected as Sam's channel"))
  expect(screen.getByRole('link', { name: /Jo/ }).textContent).toContain('Google not connected')
  const kim = within(screen.getByRole('link', { name: /Kim/ })).getByText("Kim's channel · needs reconnecting")
  expect(kim.parentElement?.className).toContain('text-status-warning')
})

it('Members: no Google lines (and no accounts asked) without the Google settings', async () => {
  available = false
  show(members)
  await screen.findByRole('link', { name: /Sam/ })
  await new Promise((r) => setTimeout(r, 30))
  expect(screen.queryByText(/Google/)).toBeNull()
  expect(calls).not.toContain('accounts')
})

it('a member’s page: their account, and Disconnect says they must connect again', async () => {
  show(<MemberScreen id={2} />)
  expect(await screen.findByText("Connected as Sam's channel")).toBeTruthy()
  expect(screen.getByText(/only Sam's own playlists are changed/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  const sheet = screen.getByRole('dialog', { name: 'Disconnect Google?' })
  expect(sheet.textContent).toContain('Sam will have to connect Google again')
  expect(sheet.textContent).toContain("Their private playlists' videos leave home until they connect again.")
  fireEvent.click(within(sheet).getByRole('button', { name: 'Disconnect' }))
  await waitFor(() => expect(calls).toContain('disconnect 2'))
  expect(await screen.findByText('Google not connected')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
})

it('a member’s page: needs reconnecting, still with Disconnect', async () => {
  show(<MemberScreen id={4} />)
  expect(await screen.findByText("Kim's channel · needs reconnecting")).toBeTruthy()
  expect(screen.getByText('Kim can reconnect in Settings on their own phone.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy()
})
