import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { MembersCard } from '@/features/auth/components/members-card'
import { createWrapper } from '@/test/render'

import { MemberScreen } from './member-screen'

type P = { id: number; name: string; is_owner: boolean; created_at: string; invite_expires_at: string | null }
let profiles: P[] = []
const calls: string[] = []
const server = setupServer(
  http.get('*/api/auth/session', () =>
    HttpResponse.json({ authenticated: true, via: 'device', device_id: 1, profile_id: 1, profile_name: 'Alex', is_owner: true }),
  ),
  http.get('*/api/profiles', () => HttpResponse.json(profiles)),
  http.get('*/api/telegram/status', () => HttpResponse.json({ available: false, connected: false })),
  http.get('*/api/auth/devices', () =>
    HttpResponse.json([
      { id: 1, name: 'Alex phone', user_agent: '', created_at: '2026-11-01T00:00:00Z', last_seen_at: '2026-11-30T00:00:00Z', revoked_at: null, profile_id: 1 },
      { id: 3, name: 'Sam phone', user_agent: '', created_at: '2026-11-01T00:00:00Z', last_seen_at: '2026-11-30T00:00:00Z', revoked_at: null, profile_id: 2 },
    ]),
  ),
  http.post('*/api/profiles', async ({ request }) => {
    const { name } = (await request.json()) as { name: string }
    const p = { id: 9, name, is_owner: false, created_at: '2026-11-30T00:00:00Z', invite_expires_at: null }
    profiles.push(p)
    return HttpResponse.json(p, { status: 201 })
  }),
  http.post('*/api/profiles/:id/invites', ({ params }) => {
    calls.push(`invite ${params.id}`)
    profiles.find((p) => p.id === Number(params.id))!.invite_expires_at = '2026-12-07T00:00:00Z'
    return HttpResponse.json({ code: 'K7QM-4RXT', url: 'https://car.example.com/join#K7QM-4RXT', expires_at: '2026-12-07T00:00:00Z' }, { status: 201 })
  }),
  http.delete('*/api/profiles/:id/invites', ({ params }) => {
    calls.push(`withdraw ${params.id}`)
    profiles.find((p) => p.id === Number(params.id))!.invite_expires_at = null
    return new HttpResponse(null, { status: 204 })
  }),
  http.patch('*/api/profiles/:id', async ({ params, request }) => {
    const p = profiles.find((x) => x.id === Number(params.id))!
    p.name = ((await request.json()) as { name: string }).name
    return HttpResponse.json(p)
  }),
  http.delete('*/api/profiles/:id', ({ params }) => {
    calls.push(`remove ${params.id}`)
    profiles = profiles.filter((p) => p.id !== Number(params.id))
    return new HttpResponse(null, { status: 204 })
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  calls.length = 0
  vi.unstubAllGlobals()
})
afterAll(() => server.close())
const reset = () => {
  profiles = [
    { id: 1, name: 'Alex', is_owner: true, created_at: '2026-11-01T00:00:00Z', invite_expires_at: null },
    { id: 2, name: 'Sam', is_owner: false, created_at: '2026-11-02T00:00:00Z', invite_expires_at: null },
  ]
}

function show(ui: React.ReactNode) {
  reset()
  const Wrapper = createWrapper()
  render(<Wrapper>{ui}</Wrapper>)
}

it('lists the profiles with their devices, and adding one opens its page', async () => {
  window.history.replaceState(null, '', '/settings')
  show(<MembersCard />)
  const sam = await screen.findByRole('link', { name: /Sam/ })
  expect(sam.getAttribute('href')).toBe('/settings/members/2')
  await waitFor(() => expect(sam.textContent).toContain('Sam phone'))
  fireEvent.click(screen.getByRole('button', { name: 'Add profile' }))
  const sheet = screen.getByRole('dialog', { name: 'Add profile' })
  fireEvent.change(within(sheet).getByLabelText('Name'), { target: { value: 'Kim' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Create' }))
  await waitFor(() => expect(window.location.pathname).toBe('/settings/members/9'))
})

it('invites: the code once, Share falls back to copying the link, Withdraw', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText } })
  show(<MemberScreen id={2} />)
  expect(await screen.findByText('Sam phone')).toBeTruthy()
  expect(screen.queryByText('Alex phone')).toBeNull() // only this profile's devices
  fireEvent.click(screen.getByRole('button', { name: 'Invite a device for Sam' }))
  const sheet = await screen.findByRole('dialog', { name: 'Invite for Sam' })
  expect(within(sheet).getByText('K7QM-4RXT')).toBeTruthy()
  expect(within(sheet).getByText('https://car.example.com/join#K7QM-4RXT')).toBeTruthy()
  fireEvent.click(within(sheet).getByRole('button', { name: 'Share link' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://car.example.com/join#K7QM-4RXT'))
  fireEvent.click(within(sheet).getByRole('button', { name: 'Withdraw invite' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(calls).toEqual(['invite 2', 'withdraw 2'])
})

it('shares through the phone’s share sheet when there is one', async () => {
  const share = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { ...navigator, share })
  show(<MemberScreen id={2} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Invite a device for Sam' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Share link' }))
  await waitFor(() => expect(share).toHaveBeenCalled())
  expect(share.mock.calls[0][0]).toMatchObject({ url: 'https://car.example.com/join#K7QM-4RXT' })
  expect(share.mock.calls[0][0].text).toContain('car.example.com/join and enter K7QM-4RXT')
})

it('renames, and removes only after confirming', async () => {
  window.history.replaceState(null, '', '/settings/members/2')
  show(<MemberScreen id={2} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Samantha' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('heading', { name: 'Samantha' })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Remove Samantha’s profile' }))
  const confirm = screen.getByRole('dialog', { name: 'Remove Samantha’s profile?' })
  fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
  expect(calls).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Remove Samantha’s profile' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }))
  await waitFor(() => expect(window.location.pathname).toBe('/settings'))
  expect(calls).toEqual(['remove 2'])
})

it('has no Remove for the owner’s own profile', async () => {
  show(<MemberScreen id={1} />)
  expect(await screen.findByRole('heading', { name: /Alex/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull()
})
