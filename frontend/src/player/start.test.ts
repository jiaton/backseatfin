import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import { CarVideoElement } from './car-video'
import type { EngineCallbacks, StreamEngine } from './engines/types'
import { handOver, saveNextNow } from './next-now'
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

const LIST = 'playlist:PLroadtrip01'

it('"Play next at once": the next video that will not load keeps its button, and the toast of the one before', async () => {
  window.history.replaceState(null, '', `/play?yt=bbbbbbbbbbb&back=/&list=${LIST}`)
  const undone = vi.fn()
  server.use(
    http.get('*/api/tube/videos/aaaaaaaaaaa/removals', () => HttpResponse.json([{ id: 7, playlist_id: 'PLroadtrip01', playlist_title: 'Road trip', video_id: 'aaaaaaaaaaa', auto: true, state: 'done' }])),
    http.post('*/api/tube/removals/7/undo', () => (undone(), HttpResponse.json({}))),
    http.get('*/api/tube/videos/:id', () => HttpResponse.json({ detail: 'Private video' }, { status: 404 })),
    http.get('*/api/tube/next', () => HttpResponse.json({ id: 'ccccccccccc', title: 'Volcano' })),
  )
  handOver(window.location.href, 'aaaaaaaaaaa', { videoTitle: 'Coastal Drive', offerRemove: false, title: () => 'Road trip' } as Parameters<typeof handOver>[2])
  await startTube()
  await vi.waitFor(() => expect(button('Play the next one: Volcano')).toBeTruthy())
  await vi.waitFor(() => expect(document.querySelector('.cm-end-toast')!.textContent).toContain('✓ Removed from Road trip (watched)'))
  button('Undo')!.click()
  await vi.waitFor(() => expect(undone).toHaveBeenCalledOnce())
})

it('"Play next at once" makes the next video ready by asking for its details, only when on', async () => {
  const asked: string[] = []
  server.use(
    http.get('*/api/tube/next', () => HttpResponse.json({ id: 'ccccccccccc', title: 'Volcano' })),
    http.get('*/api/tube/videos/:id', ({ request, params }) => {
      asked.push(`${params.id}${new URL(request.url).search}`)
      return HttpResponse.json(VIDEO)
    }),
  )
  vi.spyOn(CarVideoElement, 'engineFactory').mockReturnValue(new Promise(() => {}))
  for (const on of [false, true]) {
    asked.length = 0
    saveNextNow(on)
    window.history.replaceState(null, '', `/play?yt=aaaaaaaaaaa&back=/&list=${LIST}`)
    document.body.replaceChildren()
    await startTube()
    const video = document.querySelector('car-video')!
    for (const [key, value] of Object.entries({ currentTime: 590, readyState: 4, paused: false })) Object.defineProperty(video, key, { get: () => value })
    video.dispatchEvent(new Event('timeupdate'))
    video.dispatchEvent(new Event('timeupdate'))
    await new Promise((r) => setTimeout(r, 100))
    const list = `?${new URLSearchParams({ list: LIST })}`
    expect(asked).toEqual([`aaaaaaaaaaa${list}`, ...(on ? [`ccccccccccc${list}`] : [])])
  }
  saveNextNow(false)
})

it.each([['another playlist', '&list=playlist:PLgardening1'], ['no list', '']])('the toast never moves to a video from %s', async (_, from) => {
  const removals = vi.fn(() => HttpResponse.json([]))
  server.use(
    http.get('*/api/tube/videos/:id/removals', removals),
    http.get('*/api/tube/videos/:id', () => HttpResponse.json({ ...VIDEO, list_owned: true })),
    http.get('*/api/tube/following', () => HttpResponse.json({ channels: [], playlists: [] })),
  )
  vi.spyOn(CarVideoElement, 'engineFactory').mockReturnValue(new Promise(() => {}))
  handOver(`/play?yt=bbbbbbbbbbb&t=0&back=/&list=${LIST}`, 'aaaaaaaaaaa', { videoTitle: 'Coastal Drive', offerRemove: true, title: () => 'Road trip' } as Parameters<typeof handOver>[2])
  window.history.replaceState(null, '', `/play?yt=ddddddddddd&t=0&back=/${from}`)
  await startTube()
  await new Promise((r) => setTimeout(r, 100))
  expect(document.querySelector('car-video')).toBeTruthy()
  expect(document.querySelector('.cm-end-toast')).toBeNull()
  expect(removals).not.toHaveBeenCalled()
})
