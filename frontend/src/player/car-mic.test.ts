import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createCarButtons } from './car-buttons'
import { createMicHold } from './car-mic'

// The car media buttons' microphone (car-mic.ts): opened, held while the switch is on,
// its tracks stopped. Nothing else.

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
  return { title: 'Film', artist: 'Emby', paused: () => false, play: vi.fn(), pause: vi.fn(), seekBy: vi.fn(), seekTo: vi.fn() }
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

/** With "Use the microphone" on, unless told otherwise. */
const buttons = (opts: object = {}) => createCarButtons(player(), { mic: true, ...opts })

test('switched off (the default): getUserMedia is never called, nothing about the mic is read', async () => {
  const b = buttons()
  b.sync()
  b.stop()
  b.detach()
  await flush()
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  expect(mic.query).not.toHaveBeenCalled()
  expect(b.diag().micPerm).toBeUndefined()
})

test('switching on calls getUserMedia synchronously in the tap, audio only, right after the loop', () => {
  const b = buttons()
  void b.start({ switched: true })
  expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1) // the loop
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1) // in the same tap, nothing awaited
  expect(mic.getUserMedia).toHaveBeenCalledWith({ audio: true })
  expect(b.diag().mic).toBe('pending')
  b.stop()
})

test('on at page load (not a tap): not asked until the first tap', async () => {
  const b = buttons()
  await b.start()
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  expect(b.diag().mic).toBe('none')
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.stop()
})

// --- at page load, with the permission already granted -------------------------------

test('on at page load and granted: opened without a tap, held, the session set again', async () => {
  mic.perm.value = 'granted'
  const b = buttons()
  void b.start()
  expect(mic.getUserMedia).not.toHaveBeenCalled() // not before the permission is known
  await flush()
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  session.metadata = null
  mic.grant()
  await flush()
  expect(mic.live()).toBe(2)
  expect(session.metadata).toMatchObject({ title: 'Film' })
  for (let i = 0; i < 3; i++) void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.stop()
  expect(mic.live()).toBe(0)
})

for (const [what, set] of [
  ['prompt', () => (mic.perm.value = 'prompt')],
  ['denied', () => (mic.perm.value = 'denied')],
  ['a query that fails', () => mic.query.mockRejectedValue(new TypeError('not a permission'))],
  ['a query that throws', () => mic.query.mockImplementation(() => { throw new TypeError('no') })],
  ['no Permissions API', () => Object.defineProperty(navigator, 'permissions', { value: undefined, configurable: true })],
] as const) {
  test(`at page load, ${what}: not asked`, async () => {
    set()
    const b = buttons()
    await b.start()
    await flush()
    expect(mic.getUserMedia).not.toHaveBeenCalled()
    b.stop()
  })
}

for (const [why, end] of [
  ['switched off', (b: ReturnType<typeof buttons>) => b.stop()],
  ['left (Back, pagehide)', (b: ReturnType<typeof buttons>) => b.detach()],
] as const) {
  test(`${why} while the permission is read: never opened`, async () => {
    mic.perm.value = 'granted'
    const b = buttons()
    void b.start()
    end(b)
    await flush()
    expect(mic.getUserMedia).not.toHaveBeenCalled()
  })
  test(`${why} while the page-load call is pending: closed on arrival`, async () => {
    mic.perm.value = 'granted'
    const b = buttons()
    void b.start()
    await flush()
    end(b)
    mic.grant()
    await flush()
    expect(mic.streams).toHaveLength(1)
    expect(mic.live()).toBe(0)
    expect(b.diag().micOpen).toBe(false)
  })
}

test('a tap while the permission is read opens it at once, and only once', async () => {
  mic.perm.value = 'granted'
  const b = buttons()
  void b.start()
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  await flush()
  mic.grant()
  await flush()
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  expect(mic.live()).toBe(2)
  b.stop()
})

test('a failure at page load leaves the first tap free to ask; a failure in the tap is final', async () => {
  mic.perm.value = 'granted'
  const b = buttons()
  void b.start()
  await flush()
  mic.deny('NotReadableError')
  await flush()
  expect(b.diag().mic).toBe('NotReadableError')
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.deny('NotReadableError')
  await flush()
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  b.stop()
})

test('a tap while the page-load call is pending: should that fail, it is asked for the tap', async () => {
  mic.perm.value = 'granted'
  const b = buttons()
  void b.start()
  await flush()
  void b.start({ tap: true }) // pointerdown
  void b.start({ tap: true }) // click
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  mic.deny('AbortError')
  await flush()
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.grant()
  await flush()
  expect(mic.live()).toBe(2)
  b.stop()
})

test('play() refused at page load: the microphone opens, and the first tap brings the session', async () => {
  mic.perm.value = 'granted'
  vi.mocked(HTMLMediaElement.prototype.play).mockImplementationOnce(() => Promise.reject(new DOMException('no tap', 'NotAllowedError')))
  const b = buttons()
  void b.start()
  await flush()
  mic.grant()
  await flush()
  expect(b.diag()).toMatchObject({ play: 'NotAllowedError', micOpen: true })
  expect(session.metadata).toBeNull()
  await b.start({ tap: true })
  expect(session.metadata).toMatchObject({ title: 'Film' })
  expect(handlers.get('play')).toBeTypeOf('function')
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.stop()
})

test('back from the back/forward cache: the permission is read again, the old value not trusted', async () => {
  mic.perm.value = 'granted'
  const b = buttons()
  void b.start()
  await flush()
  mic.grant()
  await flush()
  b.detach()
  mic.perm.value = 'prompt' // withdrawn while away
  b.revive()
  await flush()
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.detach()
  mic.perm.value = 'granted'
  b.revive()
  await flush()
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.grant()
  await flush()
  expect(mic.live()).toBe(2)
  b.detach()
  expect(mic.live()).toBe(0)
})

test('off and on again while it is asked: asked anew, the first stream closed on arrival', async () => {
  const b = buttons()
  void b.start({ switched: true })
  b.stop()
  void b.start({ switched: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.grant()
  mic.grant()
  await flush()
  expect(mic.streams).toHaveLength(2)
  expect(mic.live()).toBe(2) // the second one's
  b.stop()
  expect(mic.live()).toBe(0)
})

test('held open while on, however long; later taps (pointerdown, click) never ask again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const b = buttons()
  void b.start({ tap: true })
  void b.start({ tap: true }) // its click, while asked
  mic.grant()
  await flush()
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(60_000)
    void b.start({ tap: true })
    b.sync() // the video pausing and playing
  }
  expect(mic.live()).toBe(2) // held, 10 min on
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  expect(b.diag()).toMatchObject({ mic: 'ok', micOpen: true })
  b.stop()
})

test('granted: the session is set again (metadata, handlers, playing)', async () => {
  const b = buttons()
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
] as const) {
  test(`every track stopped on ${why}`, async () => {
    const b = buttons()
    void b.start({ tap: true })
    mic.grant()
    await flush()
    expect(mic.live()).toBe(2)
    end(b)
    expect(mic.live()).toBe(0)
    expect(mic.allStopped()).toBe(true)
    expect(b.diag().micOpen).toBe(false)
    b.stop()
  })
}

test('switching on again opens it again; switching off while it is asked closes it on arrival', async () => {
  const b = buttons()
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

test('leaving while it is asked: closed on arrival too', async () => {
  const b = buttons()
  void b.start({ tap: true })
  b.detach()
  mic.grant()
  await flush()
  expect(mic.live()).toBe(0)
})

test('back from the back/forward cache: the next tap opens it again', async () => {
  const b = buttons()
  void b.start({ tap: true })
  mic.grant()
  await flush()
  b.detach()
  b.revive()
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1) // revive is no tap
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.grant()
  await flush()
  expect(mic.live()).toBe(2)
  b.stop()
})

test('a denial is recorded by name and never asked again on taps; switching on asks', async () => {
  const b = buttons()
  void b.start({ tap: true })
  mic.deny('NotAllowedError')
  await flush()
  expect(b.diag()).toMatchObject({ mic: 'NotAllowedError', micOpen: false })
  for (let i = 0; i < 5; i++) void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.stop()
  void b.start({ switched: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.deny('NotFoundError')
  await flush()
  expect(b.diag().mic).toBe('NotFoundError')
  b.stop()
})

test('the permission denied in the browser: not even switching on asks', async () => {
  mic.perm.value = 'denied'
  const b = buttons()
  await b.start()
  await flush()
  expect(b.diag().micPerm).toBe('denied')
  b.stop()
  void b.start({ switched: true })
  for (let i = 0; i < 3; i++) void b.start({ tap: true })
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  b.stop()
})

test('no mediaDevices (not a secure context): "unavailable", and taps stop asking', async () => {
  Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  const b = buttons()
  await b.start({ tap: true })
  expect(b.diag().mic).toBe('unavailable')
  await b.start({ tap: true })
  expect(b.diag().mic).toBe('unavailable')
  b.stop()
})

test('a getUserMedia that throws synchronously (Permissions Policy) is recorded', async () => {
  mic.getUserMedia.mockImplementationOnce(() => {
    throw new DOMException('policy', 'SecurityError')
  })
  const b = buttons()
  await b.start({ tap: true })
  expect(b.diag().mic).toBe('SecurityError')
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1) // not asked again on taps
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

// --- "Use the microphone" off ---------------------------------------------------------

for (const perm of ['granted', 'prompt'] as const) {
  test(`not used (the default), permission ${perm}: nothing about the microphone is touched, the card works`, async () => {
    mic.perm.value = perm
    const b = createCarButtons(player())
    const untouched = async (when: string) => {
      await flush()
      expect(mic.getUserMedia, when).not.toHaveBeenCalled()
      expect(mic.query, when).not.toHaveBeenCalled()
      expect(b.diag(), when).toMatchObject({ micOff: true, play: 'ok', state: 'playing', metadata: 'ours' })
      expect(b.diag().micPerm, when).toBeUndefined()
      expect(handlers.get('nexttrack'), when).toBeTypeOf('function')
    }
    void b.start()
    await untouched('page load')
    void b.start({ tap: true })
    await untouched('a tap')
    b.stop()
    void b.start({ switched: true })
    await untouched('switching on')
    b.detach()
    b.revive()
    await untouched('back from the back/forward cache')
    b.detach()
  })
}

test('turned off while open: every track stopped at once, the card kept, no tap opens it again', async () => {
  const b = buttons()
  void b.start({ switched: true })
  mic.grant()
  await flush()
  expect(mic.live()).toBe(2)
  b.useMic(false)
  expect(mic.live()).toBe(0) // at once
  expect(b.diag()).toMatchObject({ on: true, micOff: true, micOpen: false, elPaused: false, state: 'playing' })
  const queries = mic.query.mock.calls.length
  void b.start({ tap: true })
  b.detach()
  b.revive()
  await flush()
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  expect(mic.query).toHaveBeenCalledTimes(queries)
  b.stop()
})

test('turned off while asked: the stream is closed on arrival', async () => {
  const b = buttons()
  void b.start({ switched: true })
  b.useMic(false)
  mic.grant()
  await flush()
  expect(mic.streams).toHaveLength(1)
  expect(mic.live()).toBe(0)
  expect(mic.allStopped()).toBe(true)
  b.stop()
})

test('turned off while the page load reads the permission: not opened', async () => {
  mic.perm.value = 'granted'
  const b = buttons()
  void b.start()
  b.useMic(false)
  await flush()
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  b.stop()
})

test('turned on again: asked for synchronously in the tap, also after a refusal or back from the cache', async () => {
  const b = buttons({ mic: false })
  void b.start({ switched: true })
  b.useMic(true)
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  mic.deny()
  await flush()
  void b.start({ tap: true })
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1) // taps don't ask after a refusal
  b.useMic(false)
  b.useMic(true)
  expect(mic.getUserMedia).toHaveBeenCalledTimes(2)
  mic.grant()
  await flush()
  expect(mic.live()).toBe(2)
  b.useMic(false)
  b.detach()
  b.revive()
  b.useMic(true)
  expect(mic.getUserMedia).toHaveBeenCalledTimes(3)
  mic.grant()
  await flush()
  expect(mic.live()).toBe(2)
  b.stop()
  expect(mic.live()).toBe(0)
})

test('turned on again with the permission denied in the browser: not asked', async () => {
  mic.perm.value = 'denied'
  const b = buttons()
  void b.start()
  await flush()
  b.useMic(false)
  b.useMic(true)
  expect(mic.getUserMedia).not.toHaveBeenCalled()
  b.stop()
})

test('the choice changed while the switch is off or the page left: nothing asked', async () => {
  const b = buttons({ mic: false })
  b.useMic(true)
  void b.start({ switched: true })
  mic.grant()
  await flush()
  b.detach()
  b.useMic(false)
  b.useMic(true)
  expect(mic.getUserMedia).toHaveBeenCalledTimes(1)
  b.stop()
})

test("under Emby's layer (same origin): asked of the top page, whose tracks Back stops", async () => {
  const { topMic, frame } = fakeTop()
  const b = buttons({ self: frame })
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

test("under Emby's layer, at page load: the top page's permission decides, and its microphone opens", async () => {
  const { topMic, frame } = fakeTop()
  topMic.perm.value = 'granted'
  const b = buttons({ self: frame })
  void b.start()
  await flush()
  expect(topMic.getUserMedia).toHaveBeenCalledTimes(1)
  expect(mic.query).not.toHaveBeenCalled()
  topMic.grant()
  await flush()
  expect(topMic.live()).toBe(2)
  b.detach()
  expect(topMic.live()).toBe(0)
  expect(mic.getUserMedia).not.toHaveBeenCalled()
})

test('a top-level page (YouTube, Jellyfin) asks its own navigator', async () => {
  const b = buttons({ self: (() => { const w = { top: null as unknown, self: null as unknown }; w.top = w; w.self = w; return w as unknown as Window })() })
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

test('the module that holds the stream has no way to read or send it', () => {
  const src = readFileSync(new URL('./car-mic.ts', import.meta.url).pathname.startsWith('/src') ? 'src/player/car-mic.ts' : fileURLToPath(new URL('./car-mic.ts', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
  for (const word of ['MediaRecorder', 'AudioContext', 'createMediaStreamSource', 'srcObject', 'RTCPeerConnection', 'fetch', 'sendBeacon', 'WebSocket', 'XMLHttpRequest', 'import ']) {
    expect(src, word).not.toContain(word)
  }
  // getTracks() → stop() is the only use of a stream.
  expect(src.match(/\bs\.\w+/g)).toEqual(expect.arrayContaining(['s.getTracks']))
})
