import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { createCarButtons, loadCarButtons, loadCarMic, saveCarButtons, saveCarMic, toneWav } from './car-buttons'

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
    seekTo: vi.fn(),
    onPress: vi.fn(),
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

test('"Use the microphone": off by default (nothing stored, as the old on-by-default left it), both choices stored', () => {
  const store = new Map<string, string>([['backseatfin:car-buttons', '1']])
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
  expect(loadCarMic(storage)).toBe(false)
  saveCarMic(true, storage)
  expect(store.get('backseatfin:car-mic')).toBe('1')
  expect(loadCarMic(storage)).toBe(true) // turned on on purpose: stays on
  saveCarMic(false, storage)
  expect(store.get('backseatfin:car-mic')).toBe('0') // as 1.7 stored it
  expect(loadCarMic(storage)).toBe(false)
  expect(loadCarButtons(storage)).toBe(true) // its own key
  expect(loadCarMic({ getItem: () => { throw new Error('no storage') } })).toBe(false)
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

const ALL = ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'previoustrack', 'nexttrack', 'seekto']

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
  expect(buttons.diag()).toMatchObject({ play: 'ok', elPaused: false, state: 'playing' })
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
  expect(buttons.diag().log.map((a) => a.name)).toEqual(['seekforward', 'pause', 'pause', 'play', 'play'])
})

test('a rejected play() is recorded by error name, and a later tap tries again', async () => {
  const audio = fakeAudio()
  audio.reject = 'NotAllowedError'
  const buttons = createCarButtons(fakePlayer())
  await buttons.start()
  expect(buttons.diag()).toMatchObject({ play: 'NotAllowedError', state: 'unset' })
  expect(handlers.size).toBe(0)
  audio.reject = null
  await buttons.start()
  expect(buttons.diag()).toMatchObject({ play: 'ok', state: 'playing' })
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

// --- the action log, and seekto --------------------------------------------------------

async function carAt(position: number) {
  fakeAudio()
  let t = 1000
  const player = { ...fakePlayer(), position: () => ({ position, duration: 6000, moving: true }) }
  const buttons = createCarButtons(player, { now: () => t })
  await buttons.start()
  const press = (action: MediaSessionAction, details: object = {}, afterMs = 5000) => {
    t += afterMs
    handlers.get(action)!({ action, ...details })
  }
  return { player, buttons, press }
}

test('the last 5 actions are kept with their details, newest first', async () => {
  const { buttons, press } = await carAt(100)
  press('nexttrack')
  press('nexttrack')
  press('seekforward', { seekOffset: 30 })
  press('seekto', { seekTime: 754.2, fastSeek: true })
  press('seekto', { seekTime: 0, fastSeek: false })
  press('previoustrack')
  expect(buttons.diag().log).toEqual([
    { name: 'previoustrack', at: 31_000 },
    { name: 'seekto', at: 26_000, seekTime: 0, fastSeek: false, asPrevious: true },
    { name: 'seekto', at: 21_000, seekTime: 754.2, fastSeek: true },
    { name: 'seekforward', at: 16_000, seekOffset: 30 },
    { name: 'nexttrack', at: 11_000 },
  ])
  expect(buttons.diag().actions).toMatchObject({ nexttrack: 2, seekto: 2 })
  buttons.stop()
})

test('seekto is a real seek; without a time it only gets logged', async () => {
  const { player, buttons, press } = await carAt(100)
  press('seekto', { seekTime: 754.2 })
  expect(player.seekTo).toHaveBeenLastCalledWith(754.2)
  press('seekto')
  expect(player.seekTo).toHaveBeenCalledTimes(1)
  expect(player.seekBy).not.toHaveBeenCalled()
  expect(buttons.diag().actions.seekto).toBe(2)
  buttons.stop()
})

test('a lone seekto 0 well into the video is the car\'s "previous": −10 s, each time it\'s pressed', async () => {
  const { player, buttons, press } = await carAt(100)
  press('seekto', { seekTime: 0 })
  press('seekto', { seekTime: 0 }, 300) // pressed again at once: never the start of the film
  press('seekto', { seekTime: 0.4, fastSeek: false }, 300)
  expect(player.seekBy.mock.calls).toEqual([[-10], [-10], [-10]])
  expect(player.seekTo).not.toHaveBeenCalled()
  buttons.stop()
})

test('a seekto 0 that is a drag, or near the start, really goes to the start', async () => {
  const deep = await carAt(100)
  deep.press('seekto', { seekTime: 0, fastSeek: true })
  deep.press('seekto', { seekTime: 0 }, 200) // the finger lifted
  deep.press('seekto', { seekTime: 40 }) // a drag without fastSeek
  deep.press('seekto', { seekTime: 12 }, 200)
  deep.press('seekto', { seekTime: 0 }, 200)
  expect(deep.player.seekTo.mock.calls).toEqual([[0], [0], [40], [12], [0]])
  expect(deep.player.seekBy).not.toHaveBeenCalled()
  deep.press('seekto', { seekTime: 0 }) // 5 s later: a press again
  expect(deep.player.seekBy).toHaveBeenCalledWith(-10)
  deep.buttons.stop()

  const near = await carAt(12)
  near.press('seekto', { seekTime: 0 })
  expect(near.player.seekTo).toHaveBeenCalledWith(0)
  expect(near.player.seekBy).not.toHaveBeenCalled()
  near.buttons.stop()
})

test('each press from the car is reported for the flash; the screen\'s own taps never are', async () => {
  const { player, buttons, press } = await carAt(100)
  // What page.ts calls when the video changes, whoever did it.
  player.isPaused = true
  buttons.sync()
  buttons.syncPosition()
  await buttons.start({ tap: true })
  player.isPaused = false
  expect(player.onPress).not.toHaveBeenCalled()

  press('previoustrack')
  press('nexttrack')
  press('seekbackward', { seekOffset: 15 })
  press('seekforward')
  press('seekto', { seekTime: 0 })
  press('seekto', { seekTime: 754 })
  press('seekto', { seekTime: 60 })
  press('play') // the card only sends play: it says what it did
  press('play')
  press('stop')
  expect(player.onPress.mock.calls.map(([p]) => p)).toEqual([
    { kind: 'skip', seconds: -10 },
    { kind: 'skip', seconds: 10 },
    { kind: 'skip', seconds: -15 },
    { kind: 'skip', seconds: 10 },
    { kind: 'skip', seconds: -10 },
    { kind: 'seek', to: 754, back: false },
    { kind: 'seek', to: 60, back: true },
    { kind: 'pause' },
    { kind: 'play' },
    { kind: 'pause' },
  ])
  buttons.stop()
})

// --- Emby's layer: the loop and the session in the top page (same origin) ------------

/** A window seen from inside: its `top`, and `self` = itself. */
function asWindow(w: { top: unknown; self: unknown }) {
  w.self = w
  return w as unknown as { top: Window | null; self: Window & typeof globalThis }
}

/** A same-origin "top" window (Emby's page) with its own document, session,
 * MediaMetadata and URL, and the iframe's window looking up at it. */
function fakeTop() {
  const topHandlers = new Map<string, MediaSessionActionHandler | null>()
  const topSession = {
    metadata: null as MediaMetadata | null,
    playbackState: 'none' as MediaSessionPlaybackState,
    setActionHandler: (a: string, h: MediaSessionActionHandler | null) => topHandlers.set(a, h),
  }
  class TopMetadata {
    constructor(init: object) {
      Object.assign(this, init)
    }
  }
  const top = {
    document: document.implementation.createHTMLDocument('emby'),
    navigator: { mediaSession: topSession },
    MediaMetadata: TopMetadata,
    URL: { createObjectURL: vi.fn(() => 'blob:top-tone') },
    Blob,
  }
  const frame = asWindow({ top, self: null })
  const loop = () => (top as unknown as Record<string, { el: HTMLAudioElement } | undefined>).__bsfCarLoop?.el
  return { top, frame, topSession, topHandlers, TopMetadata, loop }
}

test('framed and same-origin: the element and the session go to the top page', async () => {
  fakeAudio()
  const { frame, top, topSession, topHandlers, TopMetadata, loop } = fakeTop()
  const buttons = createCarButtons({ ...fakePlayer(), album: 'BackseatFin' }, { self: frame })
  await buttons.start()
  expect(loop()!.ownerDocument).toBe(top.document)
  expect(top.URL.createObjectURL).toHaveBeenCalledTimes(1) // a blob: URL of the top's, outliving the layer
  expect(loop()!.src).toBe('blob:top-tone')
  for (const a of ALL) expect(topHandlers.get(a), a).toBeTypeOf('function')
  expect(topSession.metadata).toBeInstanceOf(TopMetadata)
  expect(topSession.playbackState).toBe('playing')
  expect(handlers.size).toBe(0) // the iframe's own session untouched
  expect(session.metadata).toBeNull()
  expect(buttons.diag()).toMatchObject({ host: 'top', framed: true, metadata: 'ours', state: 'playing' })
  buttons.detach()
})

test('top cross-origin (access throws) or not framed: everything stays in this page', async () => {
  fakeAudio()
  const hostile = {
    get document(): Document {
      throw new DOMException('Blocked a frame', 'SecurityError')
    },
  }
  const crossOrigin = asWindow({ top: hostile, self: null })
  const hosted = createCarButtons(fakePlayer(), { self: crossOrigin })
  await hosted.start()
  expect(hosted.diag()).toMatchObject({ host: 'frame', framed: true, metadata: 'ours' })
  expect(handlers.get('play')).toBeTypeOf('function')
  hosted.detach()

  const topLevel = asWindow({ top: null, self: null })
  topLevel.top = topLevel as unknown as Window
  const page = createCarButtons(fakePlayer(), { self: topLevel })
  await page.start()
  expect(page.diag()).toMatchObject({ host: 'frame', framed: false, state: 'playing' })
  page.stop()
})

test('one element for Emby\'s page across hand-offs; a dead layer\'s listeners are taken off', async () => {
  fakeAudio()
  const { frame, top, loop } = fakeTop()
  const first = fakePlayer()
  const a = createCarButtons(first, { self: frame })
  await a.start()
  const el = loop()
  a.detach()
  const second = fakePlayer()
  const b = createCarButtons(second, { self: frame })
  await b.start()
  expect(loop()).toBe(el)
  expect(top.URL.createObjectURL).toHaveBeenCalledTimes(1)
  // A third layer while the second never detached (its page died some other way).
  const third = fakePlayer()
  const c = createCarButtons(third, { self: frame })
  await c.start()
  expect(loop()).toBe(el)
  el!.pause() // the car's press
  expect(third.pause).toHaveBeenCalledTimes(1)
  expect(second.pause).not.toHaveBeenCalled()
  expect(first.pause).not.toHaveBeenCalled()
  c.detach()
})

test('the tone must not keep playing after the layer closes', async () => {
  vi.useFakeTimers()
  try {
    const audio = fakeAudio()
    const { frame, topSession, topHandlers, loop } = fakeTop()
    const player = fakePlayer()
    const buttons = createCarButtons(player, { self: frame })
    await buttons.start()
    loop()!.pause() // a car press: a re-play is due in 300 ms
    expect(player.pause).toHaveBeenCalledTimes(1)
    const removed = vi.spyOn(loop()!, 'removeEventListener')
    buttons.detach() // Back (or pagehide)
    buttons.detach() // idempotent
    // Our listeners are off the element: their page is gone.
    expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(['pause', 'play'])
    const calls = audio.calls
    await vi.advanceTimersByTimeAsync(10_000) // no re-play, no re-assert
    expect(audio.calls).toBe(calls)
    expect(loop()!.paused).toBe(true)
    for (const a of ALL) expect(topHandlers.get(a), a).toBeNull()
    expect(topSession.metadata).toBeNull()
    expect(topSession.playbackState).toBe('none')
    // The element's events no longer reach the dead player.
    audio.paused = false
    loop()!.dispatchEvent(new Event('play'))
    loop()!.pause()
    expect(player.pause).toHaveBeenCalledTimes(1)
    expect(player.play).not.toHaveBeenCalled()
    expect(topSession.playbackState).toBe('none')
    // Taps after leaving don't start it again.
    await buttons.start()
    expect(audio.calls).toBe(calls)
    // Emby setting its own session later isn't undone by us.
    topSession.playbackState = 'paused'
    buttons.sync()
    expect(topSession.playbackState).toBe('paused')
  } finally {
    vi.useRealTimers()
  }
})

test('set again after Emby overwrites the session: 0.5/2/5 s after start, on play/pause', async () => {
  vi.useFakeTimers()
  try {
    fakeAudio()
    const { frame, topSession, topHandlers } = fakeTop()
    const player = { ...fakePlayer(), album: 'BackseatFin' }
    const buttons = createCarButtons(player, { self: frame })
    await buttons.start()
    const emby = () => {
      topSession.metadata = { title: 'Emby Film', album: '' } as MediaMetadata
      topSession.playbackState = 'paused'
      topHandlers.set('play', () => {})
    }
    emby()
    expect(buttons.diag()).toMatchObject({ metadata: 'other', otherTitle: 'Emby Film' })
    await vi.advanceTimersByTimeAsync(500)
    expect(buttons.diag().metadata).toBe('ours')
    expect(topSession.playbackState).toBe('playing')
    topHandlers.get('play')!({ action: 'play' })
    expect(player.pause).toHaveBeenCalledTimes(1) // our handler again
    emby()
    await vi.advanceTimersByTimeAsync(1500)
    expect(buttons.diag().metadata).toBe('ours')
    emby()
    buttons.sync() // the video played or paused
    expect(topSession.metadata).toMatchObject({ title: player.title, album: 'BackseatFin' })
    expect(topSession.playbackState).toBe('playing')
    topSession.metadata = null
    expect(buttons.diag().metadata).toBe('none')
    buttons.detach()
  } finally {
    vi.useRealTimers()
  }
})
