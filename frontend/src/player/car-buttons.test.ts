import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { readFileSync } from 'node:fs'

import clipAsset from './assets/car-clip.mp3'
import { audibleWav, CLIP_TYPE, createCarButtons, DEFAULT_KICK, KICK_PRESETS, kickChoiceShown, kickWav, loadCarButtons, loadKick, saveCarButtons, saveKick, toneWav } from './car-buttons'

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

// --- Experiment: the audible kick ------------------------------------------------------

type Played = { mock: { contexts: HTMLMediaElement[] } }
const played = () => (HTMLMediaElement.prototype.play as unknown as Played).mock.contexts
const kicksPlayed = () => played().filter((el) => !el.loop)

test('the kick is 0.4 s of an audible tone at −20 dBFS, fading in and out', async () => {
  const wav = new DataView(await kickWav().arrayBuffer())
  expect(wav.getUint32(24, true)).toBe(16000)
  expect(wav.byteLength).toBe(44 + 6400 * 2)
  const samples = Array.from({ length: 6400 }, (_, i) => wav.getInt16(44 + i * 2, true))
  expect(Math.max(...samples.map(Math.abs))).toBeGreaterThan(3200) // −20 dBFS = 3277
  expect(Math.max(...samples.map(Math.abs))).toBeLessThanOrEqual(3277)
  expect(Math.abs(samples[0])).toBe(0) // no click at either end
  expect(Math.abs(samples[6399])).toBeLessThan(5)
  expect(Math.max(...samples.slice(0, 20).map(Math.abs))).toBeLessThan(100)
})

test('switching on: the kick plays synchronously in the tap, right after the loop', async () => {
  fakeAudio()
  const buttons = createCarButtons(fakePlayer(), { kick: true })
  const started = buttons.start({ switched: true })
  expect(played().map((el) => el.loop)).toEqual([true, false]) // both, no await between
  expect(kicksPlayed()[0].ownerDocument).toBe(document)
  expect(buttons.diag()).toMatchObject({ kick: 'pending', kicks: 1 })
  await started
  await Promise.resolve()
  expect(buttons.diag()).toMatchObject({ kick: 'ok', kicks: 1, play: 'ok' })
  expect(buttons.diag().kickAt).toBeTypeOf('number')
  buttons.stop()
})

test('the tap that unlocks the loop kicks once; later taps and restarts do not, switching on does', async () => {
  const audio = fakeAudio()
  audio.reject = 'NotAllowedError'
  const buttons = createCarButtons(fakePlayer(), { kick: true })
  await buttons.start() // page load, no tap yet: both refused
  await Promise.resolve()
  expect(buttons.diag()).toMatchObject({ play: 'NotAllowedError', kick: 'NotAllowedError', kicks: 1 })
  audio.reject = null
  const tap = buttons.start() // the first tap
  expect(played().map((el) => el.loop)).toEqual([true, false, true, false])
  await tap
  await Promise.resolve()
  expect(buttons.diag()).toMatchObject({ play: 'ok', kick: 'ok', kicks: 2 })
  await buttons.start() // more taps while it plays
  await buttons.start()
  buttons.stop()
  await buttons.start() // on again without the switch (e.g. back from the bfcache)
  expect(kicksPlayed()).toHaveLength(2)
  buttons.stop()
  await buttons.start({ switched: true }) // the switch: a deliberate tap
  expect(kicksPlayed()).toHaveLength(3)
  expect(new Set(kicksPlayed()).size).toBe(1) // one kick element per page
  buttons.stop()
})

test('without the experiment there is no kick', async () => {
  fakeAudio()
  const buttons = createCarButtons(fakePlayer())
  await buttons.start({ switched: true })
  expect(kicksPlayed()).toHaveLength(0)
  expect(buttons.diag()).toMatchObject({ kick: 'never', kicks: 0 })
  buttons.stop()
})

test('a kick that throws synchronously is recorded too', async () => {
  fakeAudio()
  const buttons = createCarButtons(fakePlayer(), { kick: true })
  const play = HTMLMediaElement.prototype.play as unknown as { getMockImplementation(): (this: HTMLMediaElement) => Promise<void>; mockImplementation(f: (this: HTMLMediaElement) => Promise<void>): void }
  const real = play.getMockImplementation()
  play.mockImplementation(function (this: HTMLMediaElement) {
    if (!this.loop) throw new DOMException('no', 'NotSupportedError')
    return real.call(this)
  })
  await buttons.start({ switched: true })
  expect(buttons.diag()).toMatchObject({ play: 'ok', kick: 'NotSupportedError', kicks: 1 })
  buttons.stop()
})

test("framed and same-origin: the kick plays in the top page's realm; cross-origin: here", async () => {
  fakeAudio()
  const { frame, top, loop } = fakeTop()
  const revoke = vi.fn()
  Object.assign(top.URL, { revokeObjectURL: revoke })
  const buttons = createCarButtons(fakePlayer(), { self: frame, kick: true })
  await buttons.start({ switched: true })
  const kickEl = kicksPlayed()[0]
  expect(kickEl.ownerDocument).toBe(top.document)
  expect(top.URL.createObjectURL).toHaveBeenCalledTimes(2) // the loop's and the kick's
  expect(kickEl).not.toBe(loop()) // the loop element is never re-pointed
  expect(loop()!.loop).toBe(true)
  buttons.detach()
  expect(revoke).toHaveBeenCalledWith(kickEl.src)

  const hostile = {
    get document(): Document {
      throw new DOMException('Blocked a frame', 'SecurityError')
    },
  }
  const hosted = createCarButtons(fakePlayer(), { self: asWindow({ top: hostile, self: null }), kick: true })
  await hosted.start({ switched: true })
  expect(kicksPlayed()[1].ownerDocument).toBe(document)
  hosted.detach()
})

test('leaving pauses the kick and takes its listener off; a kick resolving late is paused', async () => {
  fakeAudio()
  const { frame } = fakeTop()
  const buttons = createCarButtons(fakePlayer(), { self: frame, kick: true })
  void buttons.start({ switched: true })
  const kickEl = kicksPlayed()[0]
  const paused = vi.spyOn(kickEl, 'pause')
  const removed = vi.spyOn(kickEl, 'removeEventListener')
  buttons.detach() // before play() resolved
  expect(paused).toHaveBeenCalled()
  expect(removed.mock.calls.map(([type]) => type)).toEqual(['ended', 'pause'])
  await Promise.resolve()
  await Promise.resolve()
  expect(paused.mock.calls.length).toBeGreaterThanOrEqual(2) // and again once it resolved
})

test('the host page as an app or a tab, and its user activation, read live', () => {
  const { frame, top } = fakeTop()
  const activation = { hasBeenActive: false }
  let standalone = true
  Object.assign(top, { matchMedia: (q: string) => ({ matches: q === '(display-mode: standalone)' && standalone }) })
  Object.assign(top.navigator, { userActivation: activation })
  const buttons = createCarButtons(fakePlayer(), { self: frame, kick: true })
  expect(buttons.diag()).toMatchObject({ standalone: true, activated: false, kick: 'never' })
  standalone = false
  activation.hasBeenActive = true
  expect(buttons.diag()).toMatchObject({ standalone: false, activated: true })
  buttons.detach()
})

// --- Debug: the audible start's length, and the audible loop ----------------------------

/** A fake <audio> with its own paused state per element (the kick and the loop are two
 * elements); play() resolves at once, pause() fires 'pause'. */
function fakeElements() {
  const paused = new WeakMap<HTMLMediaElement, boolean>()
  const isPaused = (el: HTMLMediaElement) => paused.get(el) ?? true
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return isPaused(this)
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    if (isPaused(this)) {
      paused.set(this, false)
      this.dispatchEvent(new Event('play'))
    }
    return Promise.resolve()
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    if (isPaused(this)) return
    paused.set(this, true)
    this.dispatchEvent(new Event('pause'))
  })
  /** The clip ran out: paused, 'pause' then 'ended' (the spec's order). */
  const end = (el: HTMLMediaElement) => {
    paused.set(el, true)
    el.dispatchEvent(new Event('pause'))
    el.dispatchEvent(new Event('ended'))
  }
  /** Something else (the browser) paused it. */
  const pauseBy = (el: HTMLMediaElement) => {
    paused.set(el, true)
    el.dispatchEvent(new Event('pause'))
  }
  return { isPaused, end, pauseBy }
}

/** createObjectURL records each blob, so a test can read the WAV an element plays. */
function blobUrls() {
  const blobs = new Map<string, Blob>()
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { const u = `blob:${blobs.size}`; blobs.set(u, b); return u } }))
  return async (el: HTMLMediaElement) => new DataView(await blobs.get(el.getAttribute('src') ?? el.src)!.arrayBuffer())
}

const wavSeconds = (wav: DataView) => wav.getUint32(40, true) / (wav.getUint32(24, true) * 2)
const wavPeak = (wav: DataView) => {
  let peak = 0
  for (let i = 44; i < wav.byteLength; i += 2) peak = Math.max(peak, Math.abs(wav.getInt16(i, true)))
  return peak
}

test('a kick plays alongside the loop and never pauses it', async () => {
  const audio = fakeElements()
  const player = fakePlayer()
  const buttons = createCarButtons(player, { kick: true })
  await buttons.start({ switched: true })
  await Promise.resolve()
  const [loopEl, kickEl] = played()
  expect(loopEl.loop).toBe(true)
  expect(audio.isPaused(loopEl)).toBe(false)
  expect(audio.isPaused(kickEl)).toBe(false) // both at once
  audio.end(kickEl)
  expect(audio.isPaused(loopEl)).toBe(false)
  expect(buttons.diag()).toMatchObject({ loopPlays: 1, loopPauses: 0, pausedByKick: 0, carPauses: 0 })
  buttons.stop()
})

test('a browser that pauses the loop for the kick: counted, not a press, the loop plays on after', async () => {
  const audio = fakeElements()
  const player = fakePlayer()
  const buttons = createCarButtons(player, { kick: true })
  await buttons.start({ switched: true })
  await Promise.resolve()
  const [loopEl, kickEl] = played()
  audio.pauseBy(loopEl) // while the kick plays
  expect(player.pause).not.toHaveBeenCalled()
  expect(buttons.diag()).toMatchObject({ pausedByKick: 1, carPauses: 0, loopPauses: 1 })
  audio.end(kickEl)
  expect(audio.isPaused(loopEl)).toBe(false) // played again once the kick is over
  expect(buttons.diag()).toMatchObject({ loopPlays: 2, pausedByKick: 1, carPauses: 0 })
  buttons.stop()
})

test('a pause the listener lets pass says why', async () => {
  fakeElements()
  const buttons = createCarButtons(fakePlayer(), { kick: true })
  await buttons.start({ switched: true })
  buttons.stop() // switching off: our own pause
  expect(buttons.diag()).toMatchObject({ loopPauses: 1, ignoredPauses: { ours: 1 }, carPauses: 0 })
})

test('picking a length plays that clip synchronously in the tap, alongside the loop', async () => {
  const audio = fakeElements()
  const wavOf = blobUrls()
  const buttons = createCarButtons(fakePlayer(), { kick: true })
  await buttons.start({ switched: true })
  await Promise.resolve()
  const [loopEl, shortEl] = played()
  expect(wavSeconds(await wavOf(shortEl))).toBeCloseTo(0.4)
  audio.end(shortEl)
  buttons.establish('3')
  expect(played()).toHaveLength(3) // no await: inside the tap
  const longEl = played()[2]
  expect(longEl).not.toBe(loopEl)
  expect(longEl.loop).toBe(false)
  expect(buttons.diag()).toMatchObject({ kickLen: '3', kick: 'pending', kicks: 2 })
  const wav = await wavOf(longEl)
  expect(wavSeconds(wav)).toBe(3)
  expect(wavPeak(wav)).toBeLessThanOrEqual(1642) // −26 dBFS: softer for seconds of it
  expect(wavPeak(wav)).toBeGreaterThan(1600)
  expect(Math.abs(wav.getInt16(44, true))).toBe(0)
  await Promise.resolve()
  expect(buttons.diag()).toMatchObject({ kick: 'ok', kicks: 2 })
  expect(audio.isPaused(loopEl)).toBe(false)
  for (const s of [1, 2, 5]) expect(wavSeconds(new DataView(await kickWav(s).arrayBuffer()))).toBe(s)
  buttons.stop()
})

test('picking a length before the loop runs starts the loop too, both in the tap', async () => {
  fakeElements()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: '2' })
  void buttons.start()
  await Promise.resolve()
  expect(buttons.diag().kickLen).toBe('2')
  buttons.stop()
  buttons.establish('5') // switched off: only remembered
  expect(played()).toHaveLength(2)
  expect(buttons.diag().kickLen).toBe('5')
})

test('the audible loop: a second looping element beside the silent one, silenced by leaving it, off and Back', async () => {
  const audio = fakeElements()
  const wavOf = blobUrls()
  const buttons = createCarButtons(fakePlayer(), { kick: true })
  await buttons.start()
  await Promise.resolve()
  const loopEl = played()[0]
  buttons.establish('loop')
  const audible = played().at(-1)!
  expect(audible).not.toBe(loopEl) // the silent loop is never re-pointed or turned up
  expect(audible.loop).toBe(true)
  expect(loopEl.volume).toBe(1)
  const wav = await wavOf(audible)
  expect(wavSeconds(wav)).toBe(10)
  expect(wavPeak(wav)).toBeGreaterThan(500) // −36 dBFS = 519: soft, but heard
  expect(wavPeak(wav)).toBeLessThanOrEqual(519)
  await Promise.resolve()
  expect(buttons.diag()).toMatchObject({ kickLen: 'loop', kick: 'ok' })
  expect(audio.isPaused(audible)).toBe(false)
  expect(audio.isPaused(loopEl)).toBe(false)
  expect(buttons.diag().carPauses).toBe(0)

  buttons.establish('1') // leaving the option: silent again
  expect(audio.isPaused(audible)).toBe(true)
  expect(audio.isPaused(loopEl)).toBe(false)

  buttons.establish('loop')
  expect(audio.isPaused(audible)).toBe(false)
  buttons.stop() // the switch off
  expect(audio.isPaused(audible)).toBe(true)

  await buttons.start({ switched: true }) // on again: the chosen sound again
  expect(audio.isPaused(audible)).toBe(false)
  const revoke = vi.fn()
  Object.assign(URL, { revokeObjectURL: revoke })
  buttons.detach() // Back / pagehide
  expect(audio.isPaused(audible)).toBe(true)
  expect(audio.isPaused(loopEl)).toBe(true)
  expect(revoke).toHaveBeenCalledWith(audible.src)
})

test('the audible loop wav is 10 s of a soft low tone', async () => {
  const wav = new DataView(await audibleWav().arrayBuffer())
  expect(wavSeconds(wav)).toBe(10)
  expect(Math.abs(wav.getInt16(44, true))).toBe(0)
})

test('the length is remembered per browser; 0.4 s by default', () => {
  const store = new Map<string, string>()
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
  expect(loadKick(storage)).toBe('0.4')
  expect(DEFAULT_KICK).toBe('0.4')
  saveKick('3', storage)
  expect(store.get('backseatfin:car-kick')).toBe('3')
  expect(loadKick(storage)).toBe('3')
  saveKick('loop', storage)
  expect(loadKick(storage)).toBe('loop')
  saveKick('0.4', storage)
  expect(store.has('backseatfin:car-kick')).toBe(false)
  store.set('backseatfin:car-kick', '7')
  expect(loadKick(storage)).toBe('0.4') // not a preset
  expect(loadKick(undefined)).toBe('0.4')
})

test('the choice shows only with the switch on and Stats open', () => {
  expect(kickChoiceShown({ experiment: true, carButtons: true, stats: true })).toBe(true)
  expect(kickChoiceShown({ experiment: true, carButtons: false, stats: true })).toBe(false)
  expect(kickChoiceShown({ experiment: true, carButtons: true, stats: false })).toBe(false)
  expect(kickChoiceShown({ experiment: false, carButtons: true, stats: true })).toBe(false)
})

// --- Experiment: the real clip (an encoded mp3, once per page) ---------------------------

const CLIP_FILE = `${import.meta.dirname}/assets/car-clip.mp3`

test('the real clip is a small encoded mp3, not a generated WAV', () => {
  expect(clipAsset).toMatch(/car-clip.*\.mp3$/)
  expect(CLIP_TYPE).toBe('audio/mpeg')
  const bytes = readFileSync(CLIP_FILE)
  expect(bytes.byteLength).toBeLessThan(50_000)
  expect(bytes.byteLength).toBeGreaterThan(5_000)
  expect(bytes.subarray(0, 4).toString('latin1')).not.toBe('RIFF')
  // An MPEG audio frame header: 11 sync bits, then layer III.
  expect(bytes[0]).toBe(0xff)
  expect(bytes[1] & 0xe0).toBe(0xe0)
  expect((bytes[1] >> 1) & 0x3).toBe(0x1) // layer III
})

/** A clip fetch the test settles by hand; the element's blob URL records its Blob. */
function clipFetch() {
  let resolve!: (b: ArrayBuffer) => void
  let reject!: (e: unknown) => void
  const urls: string[] = []
  const fetchClip = vi.fn((url: string) => {
    urls.push(url)
    return new Promise<ArrayBuffer>((res, rej) => {
      resolve = res
      reject = rej
    })
  })
  const bytes = new Uint8Array([0xff, 0xf3, 0x70, 0xc0, 1, 2, 3]).buffer
  return { fetchClip, urls, bytes, resolve: () => resolve(bytes), reject: (e: unknown) => reject(e) }
}

const flush = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve()
}
const clipsPlayed = () => played().filter((el) => !el.loop && (el.getAttribute('src') ?? '').startsWith('blob:mp3'))

/** createObjectURL that names mp3 blobs `blob:mp3…`, and keeps every blob. */
function mp3Urls(url: { createObjectURL: unknown } = URL) {
  const blobs = new Map<string, Blob>()
  const make = (b: Blob) => {
    const u = `blob:${b.type === CLIP_TYPE ? 'mp3' : 'wav'}${blobs.size}`
    blobs.set(u, b)
    return u
  }
  if (url === URL) vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: make }))
  else Object.assign(url, { createObjectURL: vi.fn(make) })
  return blobs
}

test('prefetched at mount; the tap plays the mp3 synchronously, beside the loop, once per page', async () => {
  const audio = fakeElements()
  const blobs = mp3Urls()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', clipUrl: 'assets/car-clip-x.mp3', fetchClip: f.fetchClip })
  expect(f.urls).toEqual(['assets/car-clip-x.mp3']) // at mount, before any tap
  expect(buttons.diag()).toMatchObject({ clipLoad: 'loading', clipPlay: 'none' })
  f.resolve()
  await flush()
  expect(buttons.diag().clipLoad).toBe('ready')
  const tap = buttons.start() // the unlocking tap
  expect(played()).toHaveLength(2) // the loop and the clip, no await between
  const [loopEl, clipEl] = played()
  expect(loopEl.loop).toBe(true)
  expect(clipEl.loop).toBe(false)
  expect(buttons.diag().clipPlay).toBe('pending')
  const blob = blobs.get(clipEl.getAttribute('src')!)!
  expect(blob.type).toBe('audio/mpeg') // the fetched mp3, not a WAV
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(f.bytes))
  await tap
  await flush()
  expect(buttons.diag()).toMatchObject({ clipPlay: 'ok', play: 'ok', state: 'playing' })
  expect(buttons.diag().clipAt).toBeTypeOf('number')
  expect(audio.isPaused(loopEl)).toBe(false)
  audio.end(clipEl)
  expect(audio.isPaused(loopEl)).toBe(false) // the loop plays on
  await buttons.start() // later taps
  await buttons.start()
  buttons.stop()
  await buttons.start({ switched: true }) // switching on again: once per page, so no
  expect(clipsPlayed()).toHaveLength(1)
  expect(f.fetchClip).toHaveBeenCalledTimes(1)
  buttons.establish('clip') // an explicit pick always plays it
  expect(clipsPlayed()).toHaveLength(2)
  expect(new Set(clipsPlayed()).size).toBe(1) // one element per page
  buttons.stop()
})

test('switching on with the clip chosen plays it in that tap', async () => {
  fakeElements()
  mp3Urls()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', fetchClip: f.fetchClip })
  f.resolve()
  await flush()
  void buttons.start({ switched: true })
  expect(clipsPlayed()).toHaveLength(1)
  buttons.stop()
})

test('refused at load (no tap yet): the next tap tries again', async () => {
  fakeElements()
  const play = HTMLMediaElement.prototype.play as unknown as { getMockImplementation(): (this: HTMLMediaElement) => Promise<void>; mockImplementation(f: (this: HTMLMediaElement) => Promise<void>): void }
  const real = play.getMockImplementation()
  let refuse = true
  play.mockImplementation(function (this: HTMLMediaElement) {
    return refuse ? Promise.reject(new DOMException('no tap', 'NotAllowedError')) : real.call(this)
  })
  mp3Urls()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', fetchClip: f.fetchClip })
  f.resolve()
  await flush()
  await buttons.start()
  await flush()
  expect(buttons.diag()).toMatchObject({ play: 'NotAllowedError', clipPlay: 'NotAllowedError' })
  refuse = false
  await buttons.start()
  await flush()
  expect(buttons.diag()).toMatchObject({ play: 'ok', clipPlay: 'ok' })
  expect(clipsPlayed()).toHaveLength(2)
  buttons.stop()
})

test('not loaded at the tap: counted, and played on the next tap', async () => {
  fakeElements()
  mp3Urls()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', fetchClip: f.fetchClip })
  await buttons.start() // the tap: the loop plays, the clip isn't there yet
  expect(clipsPlayed()).toHaveLength(0)
  expect(buttons.diag()).toMatchObject({ play: 'ok', clipLoad: 'loading', clipPlay: 'none', clipEarly: 1 })
  f.resolve()
  await flush()
  buttons.start() // the next tap (the loop plays already)
  expect(clipsPlayed()).toHaveLength(1)
  await flush()
  expect(buttons.diag()).toMatchObject({ clipPlay: 'ok', clipEarly: 1 })
  buttons.start()
  expect(clipsPlayed()).toHaveLength(1)
  buttons.stop()
})

test('a failed fetch is recorded and asked again at the next tap', async () => {
  fakeElements()
  mp3Urls()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', fetchClip: f.fetchClip })
  f.reject(new Error('offline'))
  await flush()
  expect(buttons.diag().clipLoad).toBe('failed')
  await buttons.start()
  expect(f.fetchClip).toHaveBeenCalledTimes(2)
  expect(buttons.diag()).toMatchObject({ clipLoad: 'loading', clipEarly: 1 })
  buttons.stop()
})

test('a pointerdown and its click while the clip starts play it once', async () => {
  fakeElements()
  mp3Urls()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', fetchClip: f.fetchClip })
  f.resolve()
  await flush()
  void buttons.start() // pointerdown
  void buttons.start() // its click, before play() resolved
  expect(clipsPlayed()).toHaveLength(1)
  buttons.stop()
})

test("framed and same-origin: the mp3 is wrapped in the top page's Blob and URL and plays there; cross-origin: here", async () => {
  fakeElements()
  const { frame, top, loop } = fakeTop()
  class TopBlob extends Blob {}
  Object.assign(top, { Blob: TopBlob })
  const blobs = mp3Urls(top.URL)
  const revoke = vi.fn()
  Object.assign(top.URL, { revokeObjectURL: revoke })
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { self: frame, kick: true, kickPreset: 'clip', fetchClip: f.fetchClip })
  f.resolve()
  await flush()
  await buttons.start({ switched: true })
  const clipEl = clipsPlayed()[0]
  expect(clipEl.ownerDocument).toBe(top.document)
  expect(clipEl).not.toBe(loop())
  const blob = blobs.get(clipEl.getAttribute('src')!)!
  expect(blob).toBeInstanceOf(TopBlob)
  expect(blob.type).toBe(CLIP_TYPE)

  const hostile = {
    get document(): Document {
      throw new DOMException('Blocked a frame', 'SecurityError')
    },
  }
  mp3Urls()
  const g = clipFetch()
  const hosted = createCarButtons(fakePlayer(), { self: asWindow({ top: hostile, self: null }), kick: true, kickPreset: 'clip', fetchClip: g.fetchClip })
  g.resolve()
  await flush()
  await hosted.start({ switched: true })
  expect(clipsPlayed()[1].ownerDocument).toBe(document)
  hosted.detach()
  buttons.detach()
  expect(revoke).toHaveBeenCalledWith(clipEl.src)
})

test('leaving pauses the clip, takes its listeners off and revokes its URL; a late fetch makes nothing', async () => {
  const audio = fakeElements()
  mp3Urls()
  const revoke = vi.fn()
  Object.assign(URL, { revokeObjectURL: revoke })
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', fetchClip: f.fetchClip })
  f.resolve()
  await flush()
  await buttons.start()
  const clipEl = clipsPlayed()[0]
  const removed = vi.spyOn(clipEl, 'removeEventListener')
  expect(audio.isPaused(clipEl)).toBe(false)
  buttons.stop() // the switch off: silenced
  expect(audio.isPaused(clipEl)).toBe(true)
  buttons.detach()
  expect(removed.mock.calls.map(([type]) => type)).toEqual(['ended', 'pause'])
  expect(revoke).toHaveBeenCalledWith(clipEl.src)

  const g = clipFetch()
  const late = createCarButtons(fakePlayer(), { kick: true, kickPreset: 'clip', fetchClip: g.fetchClip })
  late.detach()
  const made = vi.spyOn(document, 'createElement')
  g.resolve()
  await flush()
  expect(made).not.toHaveBeenCalled()
  expect(late.diag().clipLoad).toBe('none')
})

test('the picker offers the real clip; it is remembered like the lengths, 0.4 s still the default', () => {
  expect(KICK_PRESETS).toEqual(['0.4', '1', '2', '3', '5', 'loop', 'clip', 'mic-2s', 'mic-hold'])
  const store = new Map<string, string>()
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) }
  expect(loadKick(storage)).toBe('0.4')
  saveKick('clip', storage)
  expect(store.get('backseatfin:car-kick')).toBe('clip')
  expect(loadKick(storage)).toBe('clip')
})

test('picking the real clip before it loaded: fetched then, played at the next tap', async () => {
  fakeElements()
  mp3Urls()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kick: true, fetchClip: f.fetchClip })
  await buttons.start() // 0.4 s preset; the clip is prefetched by start() anyway
  expect(f.fetchClip).toHaveBeenCalledTimes(1)
  buttons.establish('clip')
  expect(buttons.diag()).toMatchObject({ kickLen: 'clip', clipEarly: 1 })
  f.resolve()
  await flush()
  buttons.start()
  expect(clipsPlayed()).toHaveLength(1)
  buttons.stop()
})

test('without the experiment the clip is never fetched', async () => {
  fakeElements()
  const f = clipFetch()
  const buttons = createCarButtons(fakePlayer(), { kickPreset: 'clip', fetchClip: f.fetchClip })
  await buttons.start({ switched: true })
  expect(f.fetchClip).not.toHaveBeenCalled()
  expect(buttons.diag().clipLoad).toBeUndefined()
  buttons.stop()
})
