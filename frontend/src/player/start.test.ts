import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { CarVideoElement } from './car-video'
import type { EngineCallbacks, StreamEngine } from './engines/types'
import { startTube } from './start'

const TEXT = 'YouTube blocked the server for a moment. Try again in a minute.'
const VIDEO = {
  video: { id: 'aaaaaaaaaaa', title: 'Rebuilding a Camper Van', is_live: false, duration_seconds: 600 },
  description: '', chapters: [], captions: [], finished: false, following: false, list_owned: false, list_remove_after_play: false,
}
const blocked = () => HttpResponse.json({ detail: { reason: 'youtube_blocked', message: 'bot check' } }, { status: 503 })

const server = setupServer()
beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }))
beforeEach(() => window.history.replaceState(null, '', '/play?yt=aaaaaaaaaaa&back=/v/aaaaaaaaaaa'))
afterEach(() => {
  server.resetHandlers()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

const button = (name: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === name)

it("words YouTube's block when the video can't be loaded, with Retry", async () => {
  server.use(http.get('*/api/tube/videos/:id', blocked))
  await startTube()
  expect(document.querySelector('.cm-message p')?.textContent).toBe(TEXT)
  expect(button('Retry')).toBeTruthy()
})

it('any other failure keeps its detail and offers no Retry', async () => {
  server.use(http.get('*/api/tube/videos/:id', () => HttpResponse.json({ detail: 'Private video' }, { status: 404 })))
  await startTube()
  expect(document.querySelector('.cm-message p')?.textContent).toBe("Couldn't load: Private video")
  expect(button('Retry')).toBeUndefined()
})

it("words the stream's close reason in the error panel, where Retry connects again", async () => {
  server.use(http.get('*/api/tube/videos/:id', () => HttpResponse.json(VIDEO)))
  const callbacks: EngineCallbacks[] = []
  const factory = vi.spyOn(CarVideoElement, 'engineFactory').mockImplementation(async (_kind, _canvas, _url, cb) => {
    callbacks.push(cb)
    return { elapsed: () => 0, lastFrameAt: () => 0, unlockAudio() {}, setVolume() {}, stats: () => ({}), destroy() {} } as unknown as StreamEngine
  })
  await startTube()
  await vi.waitFor(() => expect(callbacks).toHaveLength(1))
  callbacks[0].onError('youtube_blocked', 'connection', 1013)
  const panel = document.querySelector<HTMLElement>('.cm-error')!
  expect(panel.hidden).toBe(false)
  expect(panel.querySelector('p')?.textContent).toBe(TEXT)
  button('Retry')!.click()
  await vi.waitFor(() => expect(factory).toHaveBeenCalledTimes(2))
  expect(panel.hidden).toBe(true)
})
