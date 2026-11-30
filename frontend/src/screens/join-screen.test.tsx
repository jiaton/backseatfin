import { fireEvent, render, screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { takeInviteFromUrl } from '@/features/auth/lib/invite-code'
import { createWrapper } from '@/test/render'

import { JoinScreen } from './join-screen'

let session: object = { authenticated: false }
let redeemed: { code: string; name: string } | null = null
let answer = 200
const server = setupServer(
  http.get('*/api/auth/session', () => HttpResponse.json(session)),
  http.post('*/api/auth/invites/redeem', async ({ request }) => {
    redeemed = (await request.json()) as { code: string; name: string }
    if (answer === 404) return HttpResponse.json({ detail: 'no such invite' }, { status: 404 })
    if (answer === 429) return HttpResponse.json({ detail: 'too many' }, { status: 429 })
    return HttpResponse.json({ authenticated: true, via: 'device', device_id: 7, profile_id: 2, profile_name: 'Sam', is_owner: false })
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  session = { authenticated: false }
  redeemed = null
  answer = 200
})
afterAll(() => server.close())

function open(hash = '#K7QM-4RXT') {
  window.history.replaceState(null, '', `/join${hash}`)
  takeInviteFromUrl()
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <JoinScreen />
    </Wrapper>,
  )
}

it('joins with the code from the link, which is gone from the address bar', async () => {
  open()
  expect(window.location.hash).toBe('')
  expect(window.location.pathname).toBe('/join')
  expect((screen.getByLabelText('Invite code') as HTMLInputElement).value).toBe('K7QM-4RXT')
  fireEvent.click(screen.getByRole('button', { name: 'Join' }))
  expect(await screen.findByRole('heading', { name: 'You’re in: Sam' })).toBeTruthy()
  expect(redeemed).toEqual({ code: 'K7QM4RXT', name: 'Phone' })
  expect(screen.getByRole('form', { name: 'Approve a new device' })).toBeTruthy() // the car's code, right here
})

it('takes a typed code', async () => {
  open('')
  const join = screen.getByRole('button', { name: 'Join' }) as HTMLButtonElement
  expect(join.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Invite code'), { target: { value: 'k7qm 4rxt' } })
  expect(join.disabled).toBe(false)
  expect(screen.queryByRole('button', { name: 'Type it' })).toBeNull()
})

it('says when the invite is used, expired or mistyped, and lets the code be typed again', async () => {
  answer = 404
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Join' }))
  expect(await screen.findByRole('heading', { name: 'This invite doesn’t work' })).toBeTruthy()
  expect(screen.getByLabelText('Invite code').getAttribute('aria-invalid')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Type it' }))
  expect((screen.getByLabelText('Invite code') as HTMLInputElement).value).toBe('')
  expect(screen.getByRole('heading', { name: 'You’re invited' })).toBeTruthy()
})

it('says to wait when the server has seen too many wrong codes', async () => {
  answer = 429
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Join' }))
  expect(await screen.findByRole('heading', { name: 'Too many tries' })).toBeTruthy()
})

it('warns that a browser signed in already switches profile', async () => {
  session = { authenticated: true, via: 'device', device_id: 3, profile_id: 3, profile_name: 'Kim', is_owner: false }
  open()
  expect((await screen.findByRole('note')).textContent).toMatch(/signed in to Kim’s profile/)
})
