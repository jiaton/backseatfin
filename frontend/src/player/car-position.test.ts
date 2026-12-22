import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createCarButtons } from './car-buttons'
import { createPositionReporter, HOLD_RATE, positionState, type VideoPosition } from './car-position'
import { CarVideoElement, defineCarVideo, SEEK_SETTLE_MS } from './car-video'
import type { EngineCallbacks, StreamEngine } from './engines/types'

/** setPositionState as Chromium 153 behaves (measured): what throws there throws here. */
function strictSetPositionState(s?: MediaPositionState) {
  if (s?.duration === undefined) {
    if (s?.position !== undefined || s?.playbackRate !== undefined) throw new TypeError('The duration must be provided.')
    return
  }
  const { duration, position = 0, playbackRate = 1 } = s
  if (Number.isNaN(duration) || duration < 0) throw new TypeError('duration')
  if (!Number.isFinite(position) || position < 0 || position > duration) throw new TypeError('position')
  if (playbackRate === 0 || !Number.isFinite(playbackRate)) throw new TypeError('playbackRate')
}

describe('positionState', () => {
  const at = (position: number, duration: number, moving = true) => positionState({ position, duration, moving })

  test('the position, the length, and a rate that moves or holds the bar', () => {
    expect(at(100, 600)).toEqual({ position: 100, duration: 600, playbackRate: 1 })
    expect(at(100, 600, false)).toEqual({ position: 100, duration: 600, playbackRate: HOLD_RATE })
    expect(HOLD_RATE).toBeGreaterThan(0) // 0 throws
    expect(HOLD_RATE * 3600).toBeLessThan(0.01)
  })

  test('clamped to 0..duration; live or unknown lengths are infinite; nothing ever throws', () => {
    expect(at(601, 600).position).toBe(600)
    expect(at(-1, 600).position).toBe(0)
    expect(at(Number.NaN, 600).position).toBe(0)
    for (const d of [Infinity, Number.NaN, 0, -5]) expect(at(50, d)).toEqual({ position: 50, duration: Infinity, playbackRate: 1 })
    const odd = [Number.NaN, Infinity, -Infinity, -1, 0, 50, 1e9]
    for (const p of odd) for (const d of odd) for (const m of [true, false]) expect(() => strictSetPositionState(at(p, d, m))).not.toThrow()
  })
})

test('no setPositionState, no session, or one that throws: recorded, never thrown', () => {
  const video = { position: 1, duration: 2, moving: true }
  for (const session of [undefined, {} as MediaSession]) {
    const r = createPositionReporter(session)
    expect(r.last).toBe('unset')
    r.set(video)
    r.clear()
    expect(r.last).toBe('unavailable')
  }
  const r = createPositionReporter({ setPositionState: () => { throw new TypeError('no') } } as unknown as MediaSession)
  r.set(video)
  expect(r.last).toBe('TypeError')
})

// --- with the car buttons and the real <car-video> ------------------------------------

const handlers = new Map<string, MediaSessionActionHandler | null>()
const setPositionState = vi.fn(strictSetPositionState)
const session = {
  metadata: null as MediaMetadata | null,
  playbackState: 'none' as MediaSessionPlaybackState,
  setActionHandler: (a: string, h: MediaSessionActionHandler | null) => handlers.set(a, h),
  setPositionState,
}
const press = (action: MediaSessionAction) => handlers.get(action)!({ action })
const last = () => setPositionState.mock.lastCall?.[0]

interface FakeEngine extends StreamEngine { cb: EngineCallbacks; at: number; waiting: boolean; jumps: number[] }
let engines: FakeEngine[] = []
const factory = CarVideoElement.engineFactory
const engine = () => engines[engines.length - 1]

beforeEach(() => {
  vi.useFakeTimers()
  handlers.clear()
  setPositionState.mockClear()
  engines = []
  Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true })
  vi.stubGlobal('MediaMetadata', class { constructor(init: object) { Object.assign(this, init) } })
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:tone' }))
  let paused = true
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => paused)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => { paused = false; return Promise.resolve() })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => { paused = true })
  // An engine that holds on pause, kept 20 s behind and has 20 s ahead of where it was at 30.
  CarVideoElement.engineFactory = (_kind, _canvas, _url, cb) => {
    const e: FakeEngine = {
      cb, at: 0, waiting: false, jumps: [],
      elapsed: () => e.at, lastFrameAt: () => performance.now(), unlockAudio() {}, setVolume() {}, destroy() {},
      stats: () => ({ framesDrawn: 0 }), buffering: () => e.waiting, pause() {}, resume: () => true,
      skipTo: (elapsed) => {
        if (elapsed < 10 || elapsed > 50) return false
        e.jumps.push(elapsed)
        e.at = elapsed
        return true
      },
    }
    engines.push(e)
    return Promise.resolve(e)
  }
})
afterEach(() => {
  CarVideoElement.engineFactory = factory
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A video started at 100 s and 30 s in, wired to the buttons as page.ts does. */
async function playing(duration = 600) {
  defineCarVideo()
  const v = document.createElement('car-video')
  document.body.append(v)
  v.source = { url: () => 'x', duration, start: 100 }
  const position = (): VideoPosition => ({ position: v.currentTime, duration: v.duration, moving: !v.paused && v.readyState >= 4 && !v.buffering })
  const b = createCarButtons({
    title: 'Film', artist: 'Emby', paused: () => v.paused, play: () => void v.play(), pause: () => v.pause(),
    seekBy: (s) => (v.currentTime += s), seekTo: (s) => (v.currentTime = s), position,
  })
  for (const type of ['playing', 'pause']) v.addEventListener(type, () => b.sync())
  for (const type of ['waiting', 'seeked', 'durationchange']) v.addEventListener(type, () => b.syncPosition())
  void v.play()
  await vi.advanceTimersByTimeAsync(0)
  await b.start()
  engine().cb.onFirstFrame()
  engine().at = 30
  return { v, b }
}

test('start, pause, resume, waiting for data: the bar moves only while the picture does', async () => {
  const { v, b } = await playing()
  expect(last()).toEqual({ position: 100, duration: 600, playbackRate: 1 })
  v.pause()
  expect(last()).toEqual({ position: 130, duration: 600, playbackRate: HOLD_RATE })
  expect(session.playbackState).toBe('playing') // the card needs it
  void v.play()
  expect(last()).toEqual({ position: 130, duration: 600, playbackRate: 1 })
  engine().waiting = true
  await vi.advanceTimersByTimeAsync(300)
  expect(last()).toMatchObject({ playbackRate: HOLD_RATE })
  engine().waiting = false
  await vi.advanceTimersByTimeAsync(300)
  expect(last()).toMatchObject({ position: 130, playbackRate: 1 })
  b.detach()
})

test('seeks: at once in the buffer; a new stream holds the bar at the target until its picture', async () => {
  const { v, b } = await playing()
  v.currentTime = 140
  expect(last()).toEqual({ position: 140, duration: 600, playbackRate: 1 })
  v.currentTime = 400
  expect(last()).toEqual({ position: 400, duration: 600, playbackRate: HOLD_RATE })
  await vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS + 1)
  engine().cb.onFirstFrame()
  expect(last()).toEqual({ position: 400, duration: 600, playbackRate: 1 })
  v.pause()
  v.currentTime = 200 // while paused
  expect(last()).toEqual({ position: 200, duration: 600, playbackRate: HOLD_RATE })
  b.detach()
})

test('no update per frame or tick', async () => {
  const { b } = await playing()
  await vi.advanceTimersByTimeAsync(6000) // past the re-asserts at 0.5, 2 and 5 s
  const calls = setPositionState.mock.calls.length
  await vi.advanceTimersByTimeAsync(60_000)
  expect(setPositionState.mock.calls.length).toBe(calls)
  b.detach()
})

for (const end of ['stop', 'detach'] as const) {
  test(`cleared on ${end}(), and not set again afterwards`, async () => {
    const { v, b } = await playing()
    b[end]()
    expect(last()).toBeUndefined()
    expect(b.diag().position).toBe('cleared')
    const calls = setPositionState.mock.calls.length
    v.currentTime = 140
    v.pause()
    expect(setPositionState.mock.calls.length).toBe(calls)
  })
}

test('live (no duration): infinite, and nothing throws', async () => {
  const { b } = await playing(Number.NaN)
  expect(b.diag().position).toEqual({ position: 100, duration: Infinity, playbackRate: 1 })
  b.detach()
})

// --- previous / next on the card: −10 s / +10 s ----------------------------------------

test('previous / next land in the kept past or the buffer with no new stream, presses add up', async () => {
  const { v, b } = await playing()
  press('nexttrack')
  expect(v.currentTime).toBe(140)
  press('previoustrack')
  press('previoustrack')
  press('previoustrack')
  expect(v.currentTime).toBe(110)
  press('nexttrack')
  press('nexttrack')
  press('nexttrack')
  expect(v.currentTime).toBe(140)
  expect(engine().jumps).toEqual([40, 30, 20, 10, 20, 30, 40])
  await vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS + 1)
  expect(engines).toHaveLength(1) // the same stream all along
  expect(last()).toMatchObject({ position: 140 })
  b.detach()
})

test('quick presses past the buffer add up too, into one new stream', async () => {
  const { v, b } = await playing()
  for (let i = 0; i < 4; i++) press('nexttrack') // 140, 150 in the buffer; 160, 170 not
  expect(v.currentTime).toBe(170)
  await vi.advanceTimersByTimeAsync(SEEK_SETTLE_MS + 1)
  expect(engines).toHaveLength(2)
  b.detach()
})
