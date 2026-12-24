import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import { createWrapper } from '@/test/render'

import { TubeSendScreen } from './tube-send-screen'

vi.mock('virtual:bsf-extensions', () => vi.importActual('@/extensions/none'))

const video = { source: 'youtube', id: 'vid00000001', title: 'Ferry Ride Through the Islands', channel_name: 'Example Channel', duration_seconds: 4410, is_live: false }
let sent: string[] = []
let looked: string[] = []
const refused = (reason: string) => HttpResponse.json({ detail: { reason, message: 'in English' } }, { status: 422 })
const server = setupServer(
  http.post('*/api/inbox/resolve', async ({ request }) => {
    const { url } = (await request.json()) as { url: string }
    looked.push(url)
    if (url.includes('playlist')) return refused('not_video')
    if (url.includes('youtu')) return HttpResponse.json(video)
    if (url.includes('example.com')) return HttpResponse.json({ ...video, source: 'example', id: 'example:a1', title: 'An Example', part: 3 })
    return refused('no_link')
  }),
  http.get('*/api/inbox', () =>
    HttpResponse.json({
      items: sent.length
        ? [{ video, sent_at: '2026-11-30T10:00:00Z', dismissed: false }]
        : [{ video: { ...video, id: 'vid00000009', title: 'An Older One' }, sent_at: '2026-11-29T10:00:00Z', dismissed: true }],
      cursor: 1,
    }),
  ),
  http.post('*/api/inbox/send', async ({ request }) => {
    const { url } = (await request.json()) as { url: string }
    sent.push(url)
    return HttpResponse.json({ video, sent_at: '2026-11-30T10:00:00Z', dismissed: false })
  }),
)
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }))
afterEach(() => {
  server.resetHandlers()
  sent = []
  looked = []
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
  expect(screen.getByText("There's no link to a video in that.")).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'Video link' }), { target: { value: 'https://youtu.be/vid00000001' } })
  expect(await screen.findByRole('heading', { name: 'Ferry Ride Through the Islands' })).toBeTruthy()
  expect(screen.queryByText('Shared from YouTube')).toBeNull()
})

it('a server refusal is worded too', async () => {
  server.use(http.post('*/api/inbox/send', () => refused('no_link')))
  show('https://youtu.be/vid00000001')
  await screen.findByRole('heading', { name: 'Ferry Ride Through the Islands' })
  fireEvent.click(screen.getByRole('button', { name: 'Send to car' }))
  expect(await screen.findByText("There's no link to a video in that.")).toBeTruthy()
})

it('the install tip names YouTube only when there is nothing else', async () => {
  show('')
  expect(screen.getByText(/^Send straight from YouTube: /).textContent).toMatch(/pick BackseatFin in the Share menu there\.$/)
})

it('names the source and the part of a video that is not from YouTube', async () => {
  show('https://videos.example.com/watch/a1?part=3')
  expect(await screen.findByRole('heading', { name: 'An Example' })).toBeTruthy()
  expect(screen.getByText('example · Part 3')).toBeTruthy() // no extension in this build: its bare name
  expect(screen.queryByText('Shared from YouTube')).toBeNull()
})

it('says when the link could not be looked up, and can still send', async () => {
  server.use(http.post('*/api/inbox/resolve', () => refused('failed')))
  show('https://videos.example.com/watch/a1')
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't look up that link.")
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Send to car' })
  expect(button.disabled).toBe(false)
  let sends = 0
  server.use(http.post('*/api/inbox/send', () => (sends++, refused('failed'))))
  fireEvent.click(button)
  await waitFor(() => expect(sends).toBe(1))
  expect((await screen.findByRole('alert')).textContent).toBe("Couldn't look up that link.")
})

it('looks a typed link up once it stands still, not at every letter', async () => {
  show('')
  const field = screen.getByRole('textbox', { name: 'Video link' })
  for (const value of ['https://y', 'https://youtu.be/vid', 'https://youtu.be/vid00000001']) fireEvent.change(field, { target: { value } })
  expect(await screen.findByRole('heading', { name: 'Ferry Ride Through the Islands' })).toBeTruthy()
  expect(looked).toEqual(['https://youtu.be/vid00000001'])
})

it("a YouTube preview shows views, age and LIVE", async () => {
  const published_at = new Date(Date.now() - 3 * 86_400_000).toISOString()
  server.use(http.post('*/api/inbox/resolve', () => HttpResponse.json({ ...video, view_count: 1200, published_at, is_live: true })))
  show('https://youtu.be/vid00000001')
  expect(await screen.findByText('Example Channel · 1.2K views · 3 days ago')).toBeTruthy()
  expect(screen.getByText('LIVE')).toBeTruthy()
})

it('a share longer than the server takes is looked up and sent as its links', async () => {
  show(`${'word '.repeat(500)}https://youtu.be/vid00000001`)
  await screen.findByRole('heading', { name: 'Ferry Ride Through the Islands' })
  fireEvent.click(screen.getByRole('button', { name: 'Send to car' }))
  await screen.findByText('Sent to the car')
  expect([looked, sent]).toEqual([['https://youtu.be/vid00000001'], ['https://youtu.be/vid00000001']])
})
