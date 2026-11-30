import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'

import { createWrapper } from '@/test/render'

import { TubeSendScreen } from './tube-send-screen'

const video = { id: 'vid00000001', title: 'Ferry Ride Through the Islands', channel_name: 'Example Channel', duration_seconds: 4410, is_live: false }
let sent: string[] = []
const server = setupServer(
  http.get('*/api/tube/link', ({ request }) => {
    const url = new URL(request.url).searchParams.get('url') ?? ''
    if (url.includes('playlist')) return HttpResponse.json({ kind: 'playlist', id: 'PLexample' })
    if (url.includes('youtu')) return HttpResponse.json({ kind: 'video', id: 'vid00000001' })
    return HttpResponse.json({ detail: 'not a YouTube link' }, { status: 422 })
  }),
  http.get('*/api/tube/videos/:id', () =>
    HttpResponse.json({ video, description: '', chapters: [], captions: [], finished: false, later: false, following: false }),
  ),
  http.get('*/api/tube/inbox', () =>
    HttpResponse.json({
      items: sent.length
        ? [{ video, sent_at: '2026-11-30T10:00:00Z', dismissed: false }]
        : [{ video: { ...video, id: 'vid00000009', title: 'An Older One' }, sent_at: '2026-11-29T10:00:00Z', dismissed: true }],
      cursor: 1,
    }),
  ),
  http.post('*/api/tube/send', async ({ request }) => {
    const { url } = (await request.json()) as { url: string }
    sent.push(url)
    return HttpResponse.json({ video, sent_at: '2026-11-30T10:00:00Z', dismissed: false })
  }),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  sent = []
})
afterAll(() => server.close())

function show(shared: string) {
  const Wrapper = createWrapper()
  render(
    <Wrapper>
      <TubeSendScreen shared={shared} />
    </Wrapper>,
  )
}

it("shows the video shared from YouTube first, then sends YouTube's text as it came", async () => {
  show('Ferry Ride Through the Islands https://youtu.be/vid00000001')
  expect(await screen.findByRole('heading', { name: 'Ferry Ride Through the Islands' })).toBeTruthy()
  expect(screen.getByText('Shared from YouTube')).toBeTruthy()
  expect(screen.getByText('Seen in the car')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Send to car' }))
  expect(await screen.findByText('Sent to the car')).toBeTruthy()
  expect(sent).toEqual(['Ferry Ride Through the Islands https://youtu.be/vid00000001'])
  await waitFor(() => expect(screen.getByText('Waiting in the car')).toBeTruthy())
})

it('says a playlist link cannot be sent, before trying', async () => {
  show('https://www.youtube.com/playlist?list=PLexample')
  expect(await screen.findByText('Only a video can be sent to the car, not a channel or playlist.')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Send to car' }) as HTMLButtonElement).disabled).toBe(true)
})

it('says when there is no link at all, and takes a pasted one', async () => {
  show('just some words')
  expect(screen.getByText("There's no YouTube link in that.")).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'YouTube link' }), { target: { value: 'https://youtu.be/vid00000001' } })
  expect(await screen.findByRole('heading', { name: 'Ferry Ride Through the Islands' })).toBeTruthy()
  expect(screen.queryByText('Shared from YouTube')).toBeNull()
})

it('a server refusal is worded too', async () => {
  server.use(http.post('*/api/tube/send', () => HttpResponse.json({ detail: 'no YouTube link in that' }, { status: 422 })))
  show('https://youtu.be/vid00000001')
  await screen.findByRole('heading', { name: 'Ferry Ride Through the Islands' })
  fireEvent.click(screen.getByRole('button', { name: 'Send to car' }))
  expect(await screen.findByText("There's no YouTube link in that.")).toBeTruthy()
})
