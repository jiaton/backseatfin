import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { createWrapper } from '@/test/render'

import { InboxBanner } from './inbox-banner'

const dismissed: string[] = []
const server = setupServer(
  http.post('*/api/inbox/:id/dismiss', ({ params }) => {
    dismissed.push(String(params.id))
    return new HttpResponse(null, { status: 204 })
  }),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  dismissed.length = 0
})
afterAll(() => server.close())

const item = { video: { source: 'youtube', id: 'vid00000001', title: 'Ferry Ride Through the Islands', channel_name: 'Example Channel', duration_seconds: 4410, is_live: false }, sent_at: '2026-11-30T10:00:00Z', dismissed: false }

function show(onClose = vi.fn()) {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <InboxBanner item={item} onClose={onClose} />
    </Wrapper>,
  )
  return onClose
}

it('offers Play, Open and ×; Play goes to the player and back here', () => {
  show()
  expect(screen.getByRole('status', { name: 'Sent from your phone' })).toBeTruthy()
  expect(screen.getByText('Ferry Ride Through the Islands')).toBeTruthy()
  const play = screen.getByRole('link', { name: 'Play' }).getAttribute('href')!
  expect(play).toMatch(/^\/play\?yt=vid00000001&t=0&back=%2F/)
  expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/v/vid00000001')
})

it('× closes it and tells the server (the row keeps the video)', async () => {
  const onClose = show()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(onClose).toHaveBeenCalledOnce()
  await waitFor(() => expect(dismissed).toEqual(['vid00000001']))
})
