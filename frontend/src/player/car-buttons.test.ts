import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { createCarButtons, loadCarButtons, saveCarButtons, toneWav } from './car-buttons'

const handlers = new Map<string, MediaSessionActionHandler | null>()
const session = {
  metadata: null as MediaMetadata | null,
  playbackState: 'none' as MediaSessionPlaybackState,
  setActionHandler: (a: string, h: MediaSessionActionHandler | null) => handlers.set(a, h),
}

beforeEach(() => {
  handlers.clear()
  Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true })
  vi.stubGlobal('MediaMetadata', class { constructor(init: object) { Object.assign(this, init) } })
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:tone' }))
})
afterEach(() => vi.restoreAllMocks())

function fakePlayer() {
  const p = { isPaused: false, title: 'Show S1E2 · Pilot', artist: 'Jellyfin' }
  return Object.assign(p, {
    paused: () => p.isPaused,
    play: vi.fn(() => (p.isPaused = false)),
    pause: vi.fn(() => (p.isPaused = true)),
    seekBy: vi.fn(),
  })
}

test('the loop is 10 s of a quiet tone, not silence', async () => {
  const wav = new DataView(await toneWav().arrayBuffer())
  expect(wav.byteLength).toBe(44 + 8000 * 10 * 2)
  const samples = Array.from({ length: 320 }, (_, i) => Math.abs(wav.getInt16(44 + i * 2, true)))
  expect(Math.max(...samples)).toBe(33) // −60 dBFS
})

test('remembered per browser, off by default', () => {
  const store = new Map<string, string>()
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
  expect(loadCarButtons(storage)).toBe(false)
  saveCarButtons(true, storage)
  expect(loadCarButtons(storage)).toBe(true)
  saveCarButtons(false, storage)
  expect(loadCarButtons(storage)).toBe(false)
})

/** A fake <audio>: play() resolves or rejects as told, and fires play/pause events. */
function fakeAudio() {
  const state = { paused: true, reject: null as null | string, calls: 0 }
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(() => state.paused)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    state.calls++
    if (state.reject) return Promise.reject(new DOMException('refused', state.reject))
    state.paused = false
    this.dispatchEvent(new Event('play'))
    return Promise.resolve()
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (state.paused) return
    state.paused = true
    this.dispatchEvent(new Event('pause'))
  })
  return state
}

const ALL = ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack']

beforeEach(() => {
  session.metadata = null
  session.playbackState = 'none'
})

test('play() runs synchronously inside start(); handlers and metadata only after it resolves', async () => {
  fakeAudio()
  const buttons = createCarButtons({ ...fakePlayer(), album: 'BackseatFin' })
  const started = buttons.start()
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1) // no await before it
  expect(handlers.size).toBe(0)
  expect(session.metadata).toBeNull()
  expect(buttons.diag().play).toBe('pending')
  await started
  for (const a of ALL) expect(handlers.get(a), a).toBeTypeOf('function')
  expect(session.metadata).toMatchObject({ title: 'Show S1E2 · Pilot', artist: 'Jellyfin', album: 'BackseatFin' })
  expect(buttons.diag()).toMatchObject({ play: 'ok', tries: 1, elPaused: false, state: 'playing' })
})

test("playbackState stays 'playing' through the video's pauses while on, 'none' when off", async () => {
  fakeAudio()
  const player = fakePlayer()
  const buttons = createCarButtons(player)
  await buttons.start()
  player.isPaused = true
  buttons.sync()
  expect(session.playbackState).toBe('playing')
  player.isPaused = false
  buttons.sync()
  expect(session.playbackState).toBe('playing')
  buttons.stop()
  expect(session.playbackState).toBe('none')
  expect(buttons.diag().state).toBe('none')
  for (const a of ALL) expect(handlers.get(a), a).toBeNull()
  buttons.sync()
  expect(session.playbackState).toBe('none') // off stays off
})

test("'play' and 'pause' both toggle, and the diagnostics count them", async () => {
  fakeAudio()
  const player = fakePlayer()
  const buttons = createCarButtons(player)
  await buttons.start()
  handlers.get('play')!({ action: 'play' })
  expect(player.isPaused).toBe(true)
  handlers.get('play')!({ action: 'play' })
  expect(player.isPaused).toBe(false)
  handlers.get('pause')!({ action: 'pause' })
  expect(player.isPaused).toBe(true)
  handlers.get('pause')!({ action: 'pause' })
  expect(player.isPaused).toBe(false)
  handlers.get('seekforward')!({ action: 'seekforward' })
  expect(player.seekBy).toHaveBeenCalledWith(10)
  expect(buttons.diag().actions).toEqual({ play: 2, pause: 2, seekforward: 1 })
  expect(buttons.diag().lastAction?.name).toBe('seekforward')
})

test('a rejected play() is recorded by error name, and a later tap tries again', async () => {
  const audio = fakeAudio()
  audio.reject = 'NotAllowedError'
  const buttons = createCarButtons(fakePlayer())
  await buttons.start()
  expect(buttons.diag()).toMatchObject({ play: 'NotAllowedError', tries: 1, state: 'unset' })
  expect(handlers.size).toBe(0)
  audio.reject = null
  await buttons.start()
  expect(buttons.diag()).toMatchObject({ play: 'ok', tries: 2, state: 'playing' })
})

test('the car pausing the loop is a press; replayed 300 ms later, at most 5 times in 30 s', async () => {
  vi.useFakeTimers()
  try {
    const audio = fakeAudio()
    const player = fakePlayer()
    const buttons = createCarButtons(player)
    await buttons.start()
    const el = () => (HTMLMediaElement.prototype.play as unknown as { mock: { contexts: HTMLMediaElement[] } }).mock.contexts[0]
    const carPause = async () => {
      el().pause()
      await vi.advanceTimersByTimeAsync(299)
      const before = audio.calls
      await vi.advanceTimersByTimeAsync(1)
      return audio.calls - before
    }
    expect(await carPause()).toBe(1) // not before 300 ms, then once
    expect(player.pause).toHaveBeenCalledTimes(1) // the pause counted as a press
    for (let i = 0; i < 4; i++) expect(await carPause()).toBe(1)
    expect(await carPause()).toBe(0) // the 6th within 30 s: no replay
    expect(buttons.diag()).toMatchObject({ carPauses: 6, replays: 5 })
    await vi.advanceTimersByTimeAsync(30_000)
    buttons.start() // a tap starts it again
    await vi.advanceTimersByTimeAsync(0)
    expect(await carPause()).toBe(1) // the window has passed
    buttons.stop()
    expect(buttons.diag().carPauses).toBe(7) // switching off isn't the car's pause
  } finally {
    vi.useRealTimers()
  }
})

test('another media element on the page stopping makes it claim the session again', async () => {
  fakeAudio()
  const buttons = createCarButtons(fakePlayer())
  await buttons.start()
  session.playbackState = 'none'
  handlers.clear()
  const other = document.createElement('video')
  document.body.append(other)
  other.dispatchEvent(new Event('ended'))
  expect(session.playbackState).toBe('playing')
  expect(handlers.get('play')).toBeTypeOf('function')
  other.remove()
  buttons.stop()
})
