import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { createWrapper } from '@/test/render'

import { TelegramCard } from './telegram-card'
import { TelegramMemberLine } from './telegram-member'

const URL = 'https://t.me/example_bot?start=made-up_code'
let available = true
let linkedAt: string | null = null
let connectStatus = 200
let expiresIn = 600
const calls: string[] = []
const server = setupServer(
  http.get('*/api/telegram/status', () => {
    calls.push('status')
    if (!available) return HttpResponse.json({ detail: 'not set up' }, { status: 404 })
    return HttpResponse.json({ connected: linkedAt !== null, linked_at: linkedAt })
  }),
  http.post('*/api/telegram/connect', () => {
    calls.push('connect')
    if (connectStatus !== 200) return HttpResponse.json({ detail: "Telegram didn't answer" }, { status: connectStatus })
    return HttpResponse.json({ url: URL, expires_in: expiresIn })
  }),
  http.post('*/api/telegram/disconnect', () => {
    calls.push('disconnect')
    linkedAt = null
    return new HttpResponse(null, { status: 204 })
  }),
  http.get('*/api/telegram/accounts', () => {
    calls.push('accounts')
    return HttpResponse.json(linkedAt ? [{ profile_id: 2, linked_at: linkedAt }] : [])
  }),
)

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  calls.length = 0
  available = true
  linkedAt = null
  connectStatus = 200
  expiresIn = 600
  vi.useRealTimers()
})
afterAll(() => server.close())

function show(ui: React.ReactNode) {
  const Wrapper = createWrapper()
  return render(<Wrapper>{ui}</Wrapper>)
}

it('shows nothing, and asks once, when the server has no bot', async () => {
  available = false
  const { container } = show(<><TelegramCard /><TelegramMemberLine profileId={2} /></>)
  await waitFor(() => expect(calls).toEqual(['status']))
  await act(() => new Promise((r) => setTimeout(r, 30)))
  expect(container.innerHTML).toBe('')
  expect(calls).toEqual(['status'])
})

it('hands out the link and its QR, notices when the chat is connected, and disconnects', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  show(<><TelegramCard /><p data-testid="member"><TelegramMemberLine profileId={2} /></p></>)
  expect(screen.queryByRole('link', { name: 'Open Telegram' })).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Telegram' }))
  const open = await screen.findByRole('link', { name: 'Open Telegram' })
  expect(open.getAttribute('href')).toBe(URL)
  expect(open.getAttribute('rel')).toBe('noopener noreferrer')
  expect(screen.getByRole('img', { name: 'Open the bot in Telegram' })).toBeTruthy()
  expect(screen.getByTestId('member').textContent).toBe('')
  linkedAt = '2026-12-01T10:00:00Z' // Start was tapped
  await act(() => vi.advanceTimersByTimeAsync(2100))
  expect(await screen.findByText(/Since Dec 1/)).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Open Telegram' })).toBeNull()
  await waitFor(() => expect(screen.getByTestId('member').textContent).toBe('Telegram connected'))
  const asked = calls.filter((c) => c === 'status').length
  await act(() => vi.advanceTimersByTimeAsync(10_000))
  expect(calls.filter((c) => c === 'status')).toHaveLength(asked) // no more polling
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
  expect(await screen.findByRole('button', { name: 'Connect Telegram' })).toBeTruthy() // not the used link
  expect(calls.filter((c) => c === 'connect')).toHaveLength(1)
})

it('takes an expired link away and offers a new one', async () => {
  expiresIn = 0.05
  show(<TelegramCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Telegram' }))
  expect(await screen.findByText('That link has expired. Get a new one.')).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Open Telegram' })).toBeNull()
  expiresIn = 600
  fireEvent.click(screen.getByRole('button', { name: 'Connect Telegram' }))
  expect(await screen.findByRole('link', { name: 'Open Telegram' })).toBeTruthy()
  expect(screen.queryByText(/has expired/)).toBeNull()
})

it("says so when Telegram doesn't answer", async () => {
  connectStatus = 503
  show(<TelegramCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Telegram' }))
  expect((await screen.findByRole('alert')).textContent).toContain("Telegram didn't answer")
})
