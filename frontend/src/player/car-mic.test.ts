import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createCarButtons, KICK_PRESETS, type KickPreset } from './car-buttons'
import { createMicHold, MIC_BRIEF_MS } from './car-mic'
import { carMediaLine } from './diagnose'

// The microphone experiment (car-mic.ts): opened, and its tracks stopped. Nothing else.

const handlers = new Map<string, MediaSessionActionHandler | null>()
const session = {
  metadata: null as MediaMetadata | null,
  playbackState: 'none' as MediaSessionPlaybackState,
  setActionHandler: (a: string, h: MediaSessionActionHandler | null) => handlers.set(a, h),
}

/** Every way a stream could be read or sent, spied on: none may ever be called. */
function readers() {
  const recorder = vi.fn()
  const source = vi.fn()
  const socket = vi.fn()
  const peer = vi.fn()
  vi.stubGlobal('MediaRecorder', recorder)
  vi.stubGlobal('RTCPeerConnection', peer)
  vi.stubGlobal('WebSocket', socket)
  vi.stubGlobal('AudioContext', class { createMediaStreamSource = source })
  const fetchSpy = vi.fn(() => Promise.reject(new Error('no network')))
  vi.stubGlobal('fetch', fetchSpy)
  const beacon = vi.fn(() => false)
  Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true })
  const srcObject = vi.fn()
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', { set: srcObject, get: () => null, configurable: true })
  return {
    untouched() {
      for (const f of [recorder, source, socket, peer, fetchSpy, beacon, srcObject]) expect(f).not.toHaveBeenCalled()
    },
  }
}

/** A fake getUserMedia: a stream of fake tracks, granted or refused when told. */
function fakeMic() {
  const streams: { stream: MediaStream; tracks: { stop: ReturnType<typeof vi.fn>; readyState: string }[]; touched: string[] }[] = []
  let settle: { ok: () => void; no: (name: string) => void }[] = []
  const getUserMedia = vi.fn(
    () =>
      new Promise<MediaStream>((resolve, reject) => {
        const tracks = [0, 1].map(() => {
          const t = { readyState: 'live', stop: vi.fn(() => (t.readyState = 'ended')) }
          return t
        })
        const touched: string[] = []
        // Anything but getTracks() on the stream is recorded as touched.
        const stream = new Proxy({ getTracks: () => tracks }, {
          get(target, key) {
            if (key !== 'getTracks' && key !== 'then') touched.push(String(key))
            return Reflect.get(target, key)
          },
        }) as unknown as MediaStream
        settle.push({
          ok: () => {
            streams.push({ stream, tracks, touched })
            resolve(stream)
          },
          no: (name) => reject(new DOMException('no', name)),
        })
      }),
  )
  const state = { value: 'prompt' as PermissionState }
  const query = vi.fn(() => Promise.resolve({ get state() { return state.value }, onchange: null }))
  const nav = { mediaDevices: { getUserMedia }, permissions: { query } } as unknown as Navigator
  return {
    nav,
    getUserMedia,
    query,
    perm: state,
    streams,
    grant: () => settle.shift()!.ok(),
    deny: (name = 'NotAllowedError') => settle.shift()!.no(name),
    live: () => streams.flatMap((s) => s.tracks).filter((t) => t.readyState === 'live').length,
    allStopped: () => streams.every((s) => s.tracks.every((t) => t.stop.mock.calls.length === 1)),
    touched: () => streams.flatMap((s) => s.touched),
    pending: () => settle.length,
  }
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

function fakeAudio() {
  const paused = new WeakMap<HTMLMediaElement, boolean>()
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (this: HTMLMediaElement) {
    return paused.get(this) ?? true
  })
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, false)
    return Promise.resolve()
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    paused.set(this, true)
  })
}

function player() {
  return { title: 'Film', artist: 'Emby', paused: () => false, play: vi.fn(), pause: vi.fn(), seekBy: vi.fn() }
}

let mic: ReturnType<typeof fakeMic>
let spies: ReturnType<typeof readers>

beforeEach(() => {
  handlers.clear()
  session.metadata = null
  vi.stubGlobal('MediaMetadata', class { constructor(init: object) { Object.assign(this, init) } })
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:tone', revokeObjectURL: () => {} }))
  fakeAudio()
  mic = fakeMic()
  spies = readers()
  Object.defineProperty(navigator, 'mediaSession', { value: session, configurable: true })
  Object.defineProperty(navigator, 'mediaDevices', { value: mic.nav.mediaDevices, configurable: true })
  Object.defineProperty(navigator, 'permissions', { value: mic.nav.permissions, configurable: true })
})
afterEach(() => {
  // Whatever the test did: the stream was never read, attached or sent.
  spies.untouched()
  expect(mic.touched()).toEqual([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const buttons = (preset: KickPreset, opts: object = {}) => createCarButtons(player(), { kick: true, kickPreset: preset, ...opts })

test('the picker offers both microphone choices; 0.4 s stays the default', () => {
  expect(KICK_PRESETS).toEqual(expect.arrayContaining(['0.4', '1', '2', '3', '5', 'loop', 'clip', 'mic-2s', 'mic-hold']))
})

test('the unlocking tap calls getUserMedia synchronously, audio only, right after the loop', () => {
  const b = buttons('mic-2s')
  void b.start({ tap: true })
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1) // the loop
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1) // in the same tap, nothing awaited
  expect(mic.getUserMedia).toHaveBeenCalledWith({ audio: true })
  expect(b.diag().mic).toBe('pending')
  b.stop()
})

test('not a tap (the page loading): the microphone is never asked', async () => {
  const b = buttons('mic-hold')
  await b.start()
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  expect(b.diag().mic).toBe('none')
})

test('Mic (2 s): every track stopped 2 s after the grant, once per page on taps', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const b = buttons('mic-2s')
  void b.start({ tap: true })
  mic.grant()
  await flush()
  expect(b.diag()).toMatchObject({ mic: 'ok', micOpen: true })
  expect(mic.live()).toBe(2)
  vi.advanceTimersByTime(MIC_BRIEF_MS - 1)
  expect(mic.live()).toBe(2)
  vi.advanceTimersByTime(1)
  expect(mic.live()).toBe(0)
  expect(mic.allStopped()).toBe(true)
  expect(b.diag()).toMatchObject({ micOpen: false })
  void b.start({ tap: true })
  void b.start({ switched: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1) // once per page
  b.establish('mic-2s') // an explicit pick always asks again
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.grant()
  await flush()
  vi.advanceTimersByTime(MIC_BRIEF_MS)
  expect(mic.live()).toBe(0)
  b.stop()
})

test('granted: the session is set again (metadata, handlers, playing)', async () => {
  const b = buttons('mic-hold')
  await b.start({ tap: true })
  session.metadata = null
  session.playbackState = 'none'
  mic.grant()
  await flush()
  expect(session.metadata).toMatchObject({ title: 'Film' })
  expect(session.playbackState).toBe('playing')
  b.stop()
})

for (const [why, end] of [
  ['switching off', (b: ReturnType<typeof buttons>) => b.stop()],
  ['leaving (Back, pagehide)', (b: ReturnType<typeof buttons>) => b.detach()],
  ['picking another option', (b: ReturnType<typeof buttons>) => b.establish('0.4')],
] as const) {
  test(`Mic (hold): open while on, every track stopped on ${why}`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const b = buttons('mic-hold')
    void b.start({ tap: true })
    mic.grant()
    await flush()
    vi.advanceTimersByTime(60_000)
    expect(mic.live()).toBe(2) // held
    end(b)
    expect(mic.live()).toBe(0)
    expect(mic.allStopped()).toBe(true)
    expect(b.diag().micOpen).toBe(false)
    b.stop()
  })
}

test('Mic (hold): switching on again opens it again; switching off while it is asked closes it on arrival', async () => {
  const b = buttons('mic-hold')
  void b.start({ tap: true })
  mic.grant()
  await flush()
  b.stop()
  void b.start({ switched: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  b.stop() // before the grant
  mic.grant()
  await flush()
  expect(mic.live()).toBe(0)
  expect(b.diag().micOpen).toBe(false)
})

test('a denial is recorded by name and never asked again on taps; an explicit pick asks', async () => {
  const b = buttons('mic-2s')
  void b.start({ tap: true })
  mic.deny('NotAllowedError')
  await flush()
  expect(b.diag()).toMatchObject({ mic: 'NotAllowedError', micOpen: false })
  for (let i = 0; i < 5; i++) void b.start({ tap: true })
  void b.start({ switched: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.establish('mic-2s')
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.deny('NotFoundError')
  await flush()
  expect(b.diag().mic).toBe('NotFoundError')
  b.stop()
})

test('the permission denied in the browser: not even a pick asks', async () => {
  mic.perm.value = 'denied'
  const b = buttons('mic-hold')
  await flush()
  expect(b.diag().micPerm).toBe('denied')
  b.establish('mic-hold')
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  b.stop()
})

test('no mediaDevices (not a secure context): "unavailable", and taps stop asking', async () => {
  Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  const b = buttons('mic-2s')
  await b.start({ tap: true })
  expect(b.diag().mic).toBe('unavailable')
  b.stop()
})

test('a getUserMedia that throws synchronously (Permissions Policy) is recorded', async () => {
  mic.getUserMedia.mockImplementationOnce(() => {
    throw new DOMException('policy', 'SecurityError')
  })
  const b = buttons('mic-2s')
  await b.start({ tap: true })
  expect(b.diag().mic).toBe('SecurityError')
  b.stop()
})

test('without the experiment the microphone is never touched', async () => {
  const b = createCarButtons(player(), { kickPreset: 'mic-hold' })
  await b.start({ tap: true })
  b.establish('mic-2s')
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  expect(b.diag().micPerm).toBeUndefined()
  b.stop()
})

/** Emby's page (same origin) with its own navigator, and the iframe under it. */
function fakeTop() {
  const topMic = fakeMic()
  const top = {
    document: document.implementation.createHTMLDocument('emby'),
    navigator: { mediaSession: { ...session, setActionHandler: () => {} }, ...topMic.nav },
    MediaMetadata: class { constructor(init: object) { Object.assign(this, init) } },
    URL: { createObjectURL: () => 'blob:top', revokeObjectURL: () => {} },
    Blob,
  }
  const frame = { top, self: null as unknown }
  frame.self = frame
  return { topMic, frame: frame as unknown as Window }
}

test("under Emby's layer (same origin): asked of the top page, whose tracks Back stops", async () => {
  const { topMic, frame } = fakeTop()
  const b = buttons('mic-hold', { self: frame })
  void b.start({ tap: true })
  expect(topMic.getUserMedia).toHaveBeenCalledTimes(1)
  expect(mic.getUserMedia).not.toHaveBeenCalled() // never the iframe's own
  topMic.grant()
  await flush()
  expect(topMic.live()).toBe(2)
  b.detach() // Back: before the layer goes
  expect(topMic.live()).toBe(0)
  expect(topMic.touched()).toEqual([])
})

test('a top-level page (YouTube, Jellyfin) asks its own navigator', async () => {
  const b = buttons('mic-2s', { self: (() => { const w = { top: null as unknown, self: null as unknown }; w.top = w; w.self = w; return w as unknown as Window })() })
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.stop()
})

test('the permission is read in the host page and shown live', async () => {
  const m = createMicHold(mic.nav)
  await flush()
  expect(mic.query).toHaveBeenCalledWith({ name: 'microphone' })
  expect(m.diag().micPerm).toBe('prompt')
  expect(createMicHold(undefined).diag().micPerm).toBe('unknown')
})

test('stats: permission, getUserMedia result and open/closed with since when, compactly', () => {
  const base = { on: true, session: true, framed: true, host: 'top' as const, metadata: 'ours' as const, play: 'ok', tries: 1, actions: {}, state: 'playing' as const, carPauses: 0, replays: 0 }
  expect(carMediaLine({ ...base, kickLen: 'mic-2s', micPerm: 'prompt', mic: 'none', micOpen: false }, 0)).toContain('kick mic 2 s · mic perm prompt · gUM not tried · never opened')
  expect(carMediaLine({ ...base, kickLen: 'mic-2s', micPerm: 'granted', mic: 'pending', micOpen: false }, 0)).toContain('mic perm granted · gUM pending · never opened')
  expect(carMediaLine({ ...base, kickLen: 'mic-hold', micPerm: 'granted', mic: 'ok', micOpen: true, micOpenedAt: 1000 }, 4000)).toContain('kick mic hold · mic perm granted · gUM ok · open 3s')
  expect(carMediaLine({ ...base, kickLen: 'mic-2s', micPerm: 'granted', mic: 'ok', micOpen: false, micOpenedAt: 0, micClosedAt: 2000 }, 10_000)).toContain('gUM ok · closed 8s ago')
  expect(carMediaLine({ ...base, kickLen: 'mic-hold', micPerm: 'denied', mic: 'NotAllowedError', micOpen: false }, 0)).toContain('mic perm denied · gUM NotAllowedError')
  expect(carMediaLine({ ...base, kickLen: 'mic-2s', micPerm: 'unknown', mic: 'unavailable', micOpen: false }, 0)).toContain('gUM unavailable')
  // Compact: the line holds the mic, not the untried real clip, with a mic choice…
  const line = carMediaLine({ ...base, kickLen: 'mic-2s', clipLoad: 'none', clipPlay: 'none', micPerm: 'granted', mic: 'ok', micOpen: true, micOpenedAt: 0 }, 1000)
  expect(line.split('\n')[3].trim()).toBe('page ? · activated ? · kick mic 2 s · mic perm granted · gUM ok · open 1s')
  // …and no mic words with another choice, until it was asked.
  expect(carMediaLine({ ...base, kickLen: '0.4', micPerm: 'prompt', mic: 'none', micOpen: false }, 0)).not.toContain('mic')
  expect(carMediaLine({ ...base, kickLen: '0.4', micPerm: 'granted', mic: 'ok', micOpen: false, micClosedAt: 0 }, 5000)).toContain('gUM ok · closed 5s ago')
  expect(carMediaLine(base, 0)).not.toContain('mic') // without the experiment
})

test('the module that holds the stream has no way to read or send it', () => {
  const src = readFileSync(new URL('./car-mic.ts', import.meta.url).pathname.startsWith('/src') ? 'src/player/car-mic.ts' : fileURLToPath(new URL('./car-mic.ts', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  for (const word of ['MediaRecorder', 'AudioContext', 'createMediaStreamSource', 'srcObject', 'RTCPeerConnection', 'fetch', 'sendBeacon', 'WebSocket', 'XMLHttpRequest', 'import ']) {
    expect(src, word).not.toContain(word)
  }
  // getTracks() → stop() is the only use of a stream.
  expect(src.match(/\bs\.\w+/g)).toEqual(expect.arrayContaining(['s.getTracks']))
})
