import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { createWrapper } from '@/test/render'

import { goTo } from '../lib/go'
import { GoogleCard, GoogleReturnBanner } from './google-card'

vi.mock('../lib/go', () => ({ goTo: vi.fn() }))

type Status = { available: boolean; connected: boolean; channel_title?: string | null; needs_reconnect: boolean; connected_at?: string | null }
const NONE: Status = { available: true, connected: false, needs_reconnect: false }
const CONNECTED: Status = { available: true, connected: true, channel_title: "Alex's channel", needs_reconnect: false, connected_at: '2026-12-01T10:00:00Z' }
let status: Status = NONE
const calls: string[] = []
const server = setupServer(
  http.get('*/api/auth/session', () =>
    HttpResponse.json({ authenticated: true, via: 'device', device_id: 1, profile_id: 1, profile_name: 'Alex', is_owner: true }),
  ),
  http.get('*/api/google/status', () => {
    calls.push('status')
    return HttpResponse.json(status)
  }),
  http.post('*/api/google/connect', () => {
    calls.push('connect')
    return HttpResponse.json({ url: 'https://accounts.example.com/o/oauth2/auth?state=s' })
  }),
  http.post('*/api/google/disconnect', () => {
    calls.push('disconnect')
    status = NONE
    return new HttpResponse(null, { status: 204 })
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  calls.length = 0
  status = NONE
  vi.mocked(goTo).mockReset()
})
afterAll(() => server.close())

function show(ui: React.ReactNode) {
  const Wrapper = createWrapper()
  return render(<Wrapper>{ui}</Wrapper>)
}

it('shows nothing when the server has no Google settings', async () => {
  status = { available: false, connected: false, needs_reconnect: false }
  const { container } = show(<GoogleCard />)
  await waitFor(() => expect(calls).toEqual(['status']))
  await new Promise((r) => setTimeout(r, 20)) // the answer rendered: still nothing
  expect(container.innerHTML).toBe('')
})

it('connects by going to the address the server hands out (top-level)', async () => {
  show(<GoogleCard />)
  fireEvent.click(await screen.findByRole('button', { name: /Connect Google/ }))
  await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://accounts.example.com/o/oauth2/auth?state=s'))
  expect(calls.filter((c) => c !== 'status')).toEqual(['connect'])
  // A QR for the phone (shown on wide screens by CSS), signed in as this profile.
  expect(screen.getByRole('img', { name: 'Settings on your phone' })).toBeTruthy()
  expect(await screen.findByText(/signed in as Alex/)).toBeTruthy()
})

it('shows the connected account, and disconnects after a confirm', async () => {
  status = CONNECTED
  show(<GoogleCard />)
  expect(await screen.findByText("Connected as Alex's channel")).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Connect Google/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  const sheet = screen.getByRole('dialog', { name: 'Disconnect Google?' })
  expect(sheet.textContent).toContain("Alex's channel")
  expect(sheet.textContent).toContain("Your private playlists' videos leave home until you connect again.")
  expect(calls).not.toContain('disconnect') // nothing before the confirm
  fireEvent.click(sheet.querySelectorAll('button')[2]) // ×, Cancel, Disconnect
  await waitFor(() => expect(calls).toContain('disconnect'))
  expect(await screen.findByRole('button', { name: /Connect Google/ })).toBeTruthy()
})

it('says when Google needs reconnecting, with Reconnect', async () => {
  status = { ...CONNECTED, needs_reconnect: true }
  show(<GoogleCard />)
  expect(await screen.findByText("Google stopped accepting the connection for Alex's channel")).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Reconnect/ }))
  await waitFor(() => expect(goTo).toHaveBeenCalledOnce())
  expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy()
})

it('reads well without a channel name (dropped after 30 days)', async () => {
  status = { ...CONNECTED, channel_title: null }
  const first = show(<GoogleCard />)
  expect(await screen.findByText('Connected')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  expect(screen.getByRole('dialog').textContent).toContain('removed from your playlists')
  first.unmount()
  status = { ...status, needs_reconnect: true }
  show(<GoogleCard />)
  expect(await screen.findByText('Google stopped accepting the connection')).toBeTruthy()
})

it.each([
  ['connected', "Google connected: Alex's channel"],
  ['failed', "Google couldn't be connected. Try again."],
  ['denied', "Google wasn't connected: access wasn't allowed."],
])('back from Google (%s): a banner, and the query is taken off the address', async (outcome, text) => {
  status = outcome === 'connected' ? CONNECTED : NONE
  window.history.replaceState(null, '', `/settings?google=${outcome}`)
  show(<GoogleReturnBanner />)
  expect(await screen.findByText(text)).toBeTruthy()
  await waitFor(() => expect(window.location.search).toBe(''))
  expect(window.location.pathname).toBe('/settings')
  // Still there after the address changed; × closes it.
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByText(text)).toBeNull()
})

it('shows no banner on a plain Settings visit', async () => {
  window.history.replaceState(null, '', '/settings')
  const { container } = show(<GoogleReturnBanner />)
  expect(container.innerHTML).toBe('')
})
