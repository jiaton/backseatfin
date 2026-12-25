import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { CarVideoElement } from './car-video'
import { translator } from './i18n'
import type { ListEnd, ListRemoval } from './list-end'
import { handOver, loadNextNow, NEXT_NOW_KEY, saveNextNow, takeOver } from './next-now'
import { type MountOptions, mountPlayer } from './page'
import { readAppParams } from './params'
import { SERVER_LEVELS } from './quality'
import type { PlaybackSource } from './source'
import { createEndToast, END_TOAST_MS, type NextVideo, UP_NEXT_S } from './up-next'

const SERVER = 'Example Videos'
const NEXT = '/play?example=b&from=list'
const goTo = (address: string) => window.history.replaceState(null, '', address)
const list = (over: Partial<ListEnd> = {}): ListEnd => ({
  videoTitle: 'Coastal Drive',
  offerRemove: false,
  title: () => 'Road trip',
  removed: async () => null,
  remove: vi.fn(async () => ({ id: 7, auto: false })),
  undo: vi.fn(async () => {}),
  ...over,
})
const auto: ListRemoval = { id: 7, listTitle: 'Road trip', auto: true }

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  goTo('/play?example=a&from=list')
  sessionStorage.clear()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(CarVideoElement, 'engineFactory').mockReturnValue(new Promise(() => {}))
})
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'))
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A playing 600 s video whose clock the test sets. */
function player(opts: MountOptions = {}) {
  const report = vi.fn<PlaybackSource['report']>()
  const source = {
    server: SERVER,
    item: { id: 'a', title: 'Coastal Drive', duration: 600, audioTracks: [], subtitleTracks: [] },
    engines: ['webcodecs'], levels: () => SERVER_LEVELS.webcodecs, streamUrl: () => 'ws://x/', report,
  } as unknown as PlaybackSource
  mountPlayer(source, readAppParams(new URLSearchParams(), 'a'), opts)
  const video = document.querySelector('car-video') as CarVideoElement
  let now = 0
  Object.defineProperty(video, 'currentTime', { get: () => now, set: (v: number) => (now = v), configurable: true })
  Object.defineProperty(video, 'readyState', { get: () => 4, configurable: true })
  Object.defineProperty(video, 'paused', { get: () => false, configurable: true })
  const send = (type: string) => video.dispatchEvent(new Event(type))
  return {
    report, send, video,
    at: (s: number) => ((now = s), send('timeupdate')),
    settle: () => vi.advanceTimersByTimeAsync(0),
    card: () => document.querySelector<HTMLElement>('.cm-upnext')!,
  }
}
function nextVideo() {
  const play = vi.fn()
  const prepare = vi.fn(async () => {})
  const upNext = vi.fn<NonNullable<MountOptions['upNext']>>(async () => ({ title: 'Volcano', href: NEXT, play, prepare }))
  return { play, prepare, upNext }
}

it('is off until chosen, and remembered', () => {
  expect(loadNextNow()).toBe(false)
  saveNextNow(true)
  expect(localStorage.getItem(NEXT_NOW_KEY)).toBe('1')
  expect(loadNextNow()).toBe(true)
  saveNextNow(false)
  expect(localStorage.getItem(NEXT_NOW_KEY)).toBeNull()
})

it('off: nothing is asked before the end, and the card counts down', async () => {
  const next = nextVideo()
  const p = player(next)
  p.at(590)
  await p.settle()
  expect(next.upNext).not.toHaveBeenCalled()
  p.send('ended')
  await p.settle()
  expect(p.card().hidden).toBe(false)
  expect(next.play).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(UP_NEXT_S * 1000)
  expect(next.play).toHaveBeenCalledOnce()
  expect(next.prepare).not.toHaveBeenCalled()
})

it('on: made ready once, 20 s before the end, then played with no card', async () => {
  saveNextNow(true)
  const next = nextVideo()
  const p = player(next)
  p.at(579)
  await p.settle()
  expect(next.upNext).not.toHaveBeenCalled()
  for (const s of [580, 581, 300, 590]) p.at(s)
  await p.settle()
  expect(next.upNext).toHaveBeenCalledOnce()
  expect(next.prepare).toHaveBeenCalledOnce()
  expect(next.play).not.toHaveBeenCalled()
  p.send('ended')
  await p.settle()
  expect(next.play).toHaveBeenCalledOnce()
  expect(next.upNext).toHaveBeenCalledOnce()
  expect(p.card().hidden).toBe(true)
  // The end is reported in a way that survives leaving the page.
  expect(p.report.mock.calls.filter(([e]) => e === 'stopped').map((c) => c[3])).toEqual([{ leaving: true }])
})

it('the switch in the settings sheet works at once, and is there only when something can follow', async () => {
  const next = nextVideo()
  const p = player(next)
  const toggle = () => Array.from(document.querySelectorAll<HTMLElement>('.cm-sheet [role=switch]')).find((b) => b.textContent?.startsWith('Play next at once'))
  document.querySelector<HTMLElement>('[aria-haspopup=dialog]')!.click()
  expect(toggle()!.getAttribute('aria-checked')).toBe('false')
  toggle()!.click()
  expect(toggle()!.getAttribute('aria-checked')).toBe('true')
  p.send('ended')
  await p.settle()
  expect(next.play).toHaveBeenCalledOnce()
  document.body.replaceChildren()
  player()
  document.querySelector<HTMLElement>('[aria-haspopup=dialog]')!.click()
  expect(toggle()).toBeUndefined()
})

it('a failed prepare changes nothing, and a failed early answer is asked for again at the end', async () => {
  saveNextNow(true)
  const next = nextVideo()
  next.prepare.mockRejectedValue(new Error('offline'))
  next.upNext.mockRejectedValueOnce(new Error('offline'))
  const p = player(next)
  p.at(590)
  await p.settle()
  p.send('ended')
  await p.settle()
  expect(next.upNext).toHaveBeenCalledTimes(2)
  expect(next.play).toHaveBeenCalledOnce()
})

it.each(['play', 'seeking'])('%s after the end: nothing starts by itself', async (type) => {
  saveNextNow(true)
  const next = nextVideo()
  let answer: (next: NextVideo | null) => void = () => {}
  next.upNext.mockReturnValue(new Promise((done) => (answer = done)))
  const p = player(next)
  p.send('ended')
  p.send(type)
  answer({ title: 'Volcano', href: NEXT, play: next.play })
  await vi.advanceTimersByTimeAsync(5000)
  expect(next.play).not.toHaveBeenCalled()
  // Its next end counts again.
  next.upNext.mockResolvedValue({ title: 'Volcano', href: NEXT, play: next.play })
  p.send('playing')
  p.send('ended')
  await p.settle()
  expect(next.play).toHaveBeenCalledOnce()
})

it('the last of a list ends as before, with what its list has to say', async () => {
  saveNextNow(true)
  const plain = player({ upNext: async () => null })
  plain.at(590)
  plain.send('ended')
  await plain.settle()
  expect(plain.card().hidden).toBe(true)
  document.body.replaceChildren()
  const p = player({ upNext: async () => null, listEnd: list({ removed: async () => auto }), listEndFor: () => list() })
  p.at(590)
  p.send('ended')
  await p.settle()
  expect(p.card().textContent).toContain('✓ Removed from Road trip (watched)')
  expect(sessionStorage).toHaveLength(0)
})

it('a video that fails offers the next one, and never skips', async () => {
  saveNextNow(true)
  const next = nextVideo()
  const p = player(next)
  p.at(590)
  p.send('error')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(next.play).not.toHaveBeenCalled()
  document.querySelector<HTMLElement>('.cm-error .cm-next')!.click()
  expect(next.play).toHaveBeenCalledOnce()
})

it('the list goes along: the next page shows the removal, and Undo works from there', async () => {
  saveNextNow(true)
  const next = nextVideo()
  const p = player({ ...next, listEnd: list(), listEndFor: () => list() })
  p.at(590)
  await p.settle()
  p.send('ended')
  await p.settle()
  expect(next.play).toHaveBeenCalledOnce()

  document.body.replaceChildren()
  goTo(NEXT)
  const undo = vi.fn(async () => {})
  const listEndFor = vi.fn(() => list({ removed: async () => auto, undo }))
  const after = player({ listEndFor })
  await after.settle()
  expect(listEndFor).toHaveBeenCalledWith({ id: 'a', videoTitle: 'Coastal Drive', offerRemove: false, title: 'Road trip' })
  const toast = document.querySelector<HTMLElement>('.cm-end-toast')!
  expect(toast.hidden).toBe(false)
  expect(toast.textContent).toContain('✓ Removed from Road trip (watched)')
  toast.querySelector('button')!.click()
  await after.settle()
  expect(undo).toHaveBeenCalledWith(7)
  expect(toast.textContent).toContain('Put back in Road trip')
  await vi.advanceTimersByTimeAsync(END_TOAST_MS)
  expect(document.querySelector('.cm-end-toast')).toBeNull()
  expect(takeOver()).toBeUndefined() // shown once
})

it('a source that cannot show it later keeps the card, when there is something to say', async () => {
  saveNextNow(true)
  const said = nextVideo()
  const p = player({ ...said, listEnd: list({ offerRemove: true }) })
  p.send('ended')
  await p.settle()
  expect(said.play).not.toHaveBeenCalled()
  expect(p.card().textContent).toContain('Remove from Road trip & play next')
  document.body.replaceChildren()
  const quiet = nextVideo()
  const q = player({ ...quiet, listEnd: list() })
  q.send('ended')
  await q.settle()
  expect(quiet.play).toHaveBeenCalledOnce()
})

it('a report that hangs holds the next video 1.5 s at most', async () => {
  saveNextNow(true)
  const next = nextVideo()
  const p = player(next)
  p.report.mockReturnValue(new Promise<void>(() => {}))
  p.send('ended')
  await vi.advanceTimersByTimeAsync(1400)
  expect(next.play).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(200)
  expect(next.play).toHaveBeenCalledOnce()
})

it('the toast: removing by hand, then Undo; a tap holds it until its answer', async () => {
  let done: (r: ListRemoval) => void = () => {}
  const remove = vi.fn(() => new Promise<ListRemoval>((r) => (done = r)))
  const { el } = createEndToast(translator('en'), list({ offerRemove: true, remove }))
  document.body.append(el)
  await vi.advanceTimersByTimeAsync(END_TOAST_MS - 1000)
  const button = el.querySelector('button')!
  expect(button.textContent).toBe('Remove from Road trip')
  button.click()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(el.isConnected).toBe(true)
  done({ id: 7, listTitle: 'Road trip', auto: false })
  await vi.advanceTimersByTimeAsync(END_TOAST_MS - 100)
  expect(el.querySelector('button')!.textContent).toBe('Undo')
  await vi.advanceTimersByTimeAsync(200)
  expect(el.isConnected).toBe(false)
})

it('the toast asks once more for a removal that was not there yet, and says nothing without one', async () => {
  const removed = vi.fn<ListEnd['removed']>(async () => auto).mockResolvedValueOnce(null)
  const { el } = createEndToast(translator('en'), list({ removed }))
  await vi.advanceTimersByTimeAsync(0)
  expect(el.hidden).toBe(true)
  await vi.advanceTimersByTimeAsync(2000)
  expect(el.hidden).toBe(false)
  const never = vi.fn(async () => null)
  const quiet = createEndToast(translator('en'), list({ removed: never }))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(quiet.el.hidden).toBe(true)
  expect(never).toHaveBeenCalledTimes(2)
})

it('what was handed over is for the next page only, and for a minute', () => {
  const taken = (address: string) => (goTo(address), takeOver())
  for (const other of ['/play?example=b&from=other', '/play?example=b', '/play?example=c&from=list', '/play?yt=b&from=list']) {
    handOver(NEXT, 'a', list())
    expect(taken(other)).toBeUndefined()
    expect(taken(NEXT)).toBeUndefined() // dropped, not kept for later
  }
  handOver(NEXT, 'a', list())
  expect(taken(NEXT)).toMatchObject({ id: 'a', title: 'Road trip' })
  handOver(NEXT, 'a', list())
  vi.advanceTimersByTime(61_000)
  expect(taken(NEXT)).toBeUndefined()
})

it('a video of another list, played before the next one had loaded, never offers the first list', async () => {
  saveNextNow(true)
  const next = nextVideo()
  const p = player({ ...next, listEnd: list({ offerRemove: true }), listEndFor: () => list() })
  p.send('ended')
  await p.settle()
  expect(next.play).toHaveBeenCalledOnce()
  document.body.replaceChildren()
  goTo('/play?example=z&from=other')
  const listEndFor = vi.fn(() => list({ offerRemove: true }))
  const other = player({ listEndFor })
  await other.settle()
  expect(listEndFor).not.toHaveBeenCalled()
  expect(document.querySelector('.cm-end-toast')).toBeNull()
})

it('left while the next one was being asked for: shown again, it does not go on by itself', async () => {
  saveNextNow(true)
  const next = nextVideo()
  let answer: (next: NextVideo | null) => void = () => {}
  next.upNext.mockReturnValue(new Promise((done) => (answer = done)))
  const p = player(next)
  p.send('ended')
  window.dispatchEvent(new Event('pagehide'))
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  answer({ title: 'Volcano', href: NEXT, play: next.play })
  await vi.advanceTimersByTimeAsync(5000)
  expect(next.play).not.toHaveBeenCalled()
})
