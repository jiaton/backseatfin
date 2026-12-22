import { createMicHold, type MicDiag, type MicNavigator } from './car-mic'
import { createRestartDetector } from './car-seekto'
import type { CarPress } from './seek-flash'
import { createPositionReporter, type PositionDiag, type VideoPosition } from './car-position'

/** Optional (off by default, a switch in the settings sheet): the car's media card and its
 * play/pause button. The player has no media element (canvas + Web Audio), and a car
 * browser shows its media card only for an <audio> that is playing. So this plays a
 * hidden 10 s loop of a tone nobody hears (25 Hz at −60 dBFS: an all-zero file counts as
 * silent) and puts the page's Media Session on it. Current Tesla software shows the card
 * for that alone (confirmed in the car, 2026-12-22).
 *
 * Older car software showed it only while the page captured the microphone: the loop and
 * session alone, audible tones of 0.4–5 s, an audible loop, a real mp3 clip and a
 * microphone opened for 2 s all brought no card (1.2.1–1.2.6); the microphone held open
 * did. "Use the microphone (older car software)" under the switch, off by default, is for
 * those cars: it HOLDS THE MICROPHONE OPEN while the switch is on (car-mic.ts: opened and
 * its tracks later stopped, never read, recorded or sent). Off, car-mic.ts is never
 * touched: no getUserMedia, no permission read.
 *
 * The recipe that shows the card in a Tesla (Chromium 148):
 * - play() and getUserMedia() are called synchronously inside a tap, or at page load
 *   where the browser allows them without one; metadata and handlers only once play()
 *   resolved (set before, the car didn't pick them up).
 * - playbackState stays 'playing' the whole time the switch is on, whatever the video
 *   does: Chrome offers controls only for a session that plays.
 * - Every handler is set (play, pause, stop, previous/next = −10/+10 s, seekto); the
 *   card's button only ever sends "play", so play and pause both toggle. A `seekto` to the
 *   start may be the car's "previous" (car-seekto.ts).
 * - The video's own position and length are set too (car-position.ts), or the card's
 *   progress bar follows the 10 s loop.
 * - Metadata, state and handlers are set again when another media element on the page
 *   stops, since Chrome may hand the session away and back, and once the mic is granted.
 * - The car pausing the loop itself is a press too; the loop is played again 300 ms
 *   later, at most 5 times in 30 s.
 * - One element for the page's life (a new one per piece lost the presses).
 *
 * The microphone, when used: opened at page load when its permission is already granted (no prompt
 * can appear then; the same when back from the back/forward cache), else on the first tap
 * with the switch on, and on switching on; held until switched off, stop(), Back or
 * pagehide. A failure in a tap (denied, dismissed, no mediaDevices) is recorded and not
 * asked again on taps of this page; one at page load leaves the first tap free to ask.
 * Switching on asks again unless the browser says the permission is denied.
 *
 * Chrome gives a tab one media session: the top page's. On the Emby car host the player
 * is an iframe layer over Emby's own page (same origin), and a session set in the
 * iframe never reached the card. So when the top document is reachable (same origin,
 * found by touching it, never by hostname), the loop, the session and the microphone
 * live there: the element made with the top's document and URL (a blob: URL dies with the document
 * that made it), metadata with its MediaMetadata, and one element kept on the top
 * window across hand-offs (`__bsfCarLoop`; Emby's page never reloads). A tap in the
 * iframe activates its ancestors too, so play() inside the tap still works. The
 * handlers are this page's functions, so `detach()` (Back, pagehide) pauses the
 * element, removes our listeners, clears the session and stops the microphone's tracks
 * (they live in the top page), or the tone and the mic would go on under Emby's page.
 * Emby's web app sets the session for its own player, so ours is set again after play(), on the element's 'play', 0.5, 2 and 5 s after it started
 * and on every video play/pause.
 * Cross-origin top (the hosted player) or a top-level page: all of it stays here.
 *
 * What happened is kept in `diag` for the stats panel: we can't see the car's side. */

const KEY = 'backseatfin:car-buttons'
const MIC_KEY = 'backseatfin:car-mic'
const RATE = 8000
const SECONDS = 10
const HZ = 25 // RATE / HZ whole samples per period: the loop joins without a click
const AMPLITUDE = Math.round(32767 * 10 ** (-60 / 20))
const SEEK_S = 10
const REPLAY_DELAY_MS = 300
const REPLAY_MAX = 5
const REPLAY_WINDOW_MS = 30_000
/** Actions kept for the stats panel. */
const LOG_MAX = 5
const REASSERT_MS = [500, 2000, 5000]
/** The top window's property holding the loop across hand-offs. */
export const TOP_LOOP_KEY = '__bsfCarLoop'

export function loadCarButtons(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function saveCarButtons(on: boolean, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage) {
  try {
    if (on) storage?.setItem(KEY, '1')
    else storage?.removeItem(KEY)
  } catch {
    // remembered for this page only
  }
}

/** "Use the microphone" under the switch: off unless turned on. Until 1.7.2 it was on by
 * default and only off was stored, so nothing stored can't be told from a wish for it:
 * it means off now, and both choices are stored. */
export function loadCarMic(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(MIC_KEY) === '1'
  } catch {
    return false
  }
}

export function saveCarMic(use: boolean, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage) {
  try {
    storage?.setItem(MIC_KEY, use ? '1' : '0')
  } catch {
    // remembered for this page only
  }
}

/** A 16-bit mono WAV of `sample(i)`. */
function wavBytes(rate: number, samples: number, sample: (i: number) => number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples * 2)
  const v = new DataView(buf)
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF')
  v.setUint32(4, 36 + samples * 2, true)
  text(8, 'WAVE')
  text(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  text(36, 'data')
  v.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) v.setInt16(44 + i * 2, Math.round(sample(i)), true)
  return buf
}

/** The loop's bytes. */
function toneBytes(): ArrayBuffer {
  return wavBytes(RATE, RATE * SECONDS, (i) => AMPLITUDE * Math.sin((2 * Math.PI * HZ * i) / RATE))
}

/** The loop as a WAV blob. */
export function toneWav(): Blob {
  return new Blob([toneBytes()], { type: 'audio/wav' })
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })

/** Where the loop element and the Media Session live: the top page when it's ours to
 * touch (same origin), else this page. */
export interface CarMediaHost {
  where: 'top' | 'frame'
  /** The window the element is kept on across pages (top only). */
  win: Window | null
  document: Document
  session: MediaSession | undefined
  Metadata: typeof MediaMetadata | undefined
  url: Pick<typeof URL, 'createObjectURL'> & Partial<Pick<typeof URL, 'revokeObjectURL'>>
  Blob: typeof Blob
  /** The host page's navigator: the microphone is asked of it. */
  navigator: Navigator | undefined
}

type HostWindow = Window & typeof globalThis

/** Same-origin access to `top`, tried (a cross-origin top throws). */
export function carMediaHost(self: Pick<Window, 'top' | 'self'> = globalThis as unknown as Window): CarMediaHost {
  const local = (): CarMediaHost => ({
    where: 'frame',
    win: null,
    document: globalThis.document,
    session: globalThis.navigator?.mediaSession,
    Metadata: globalThis.MediaMetadata,
    url: URL,
    Blob,
    navigator: globalThis.navigator,
  })
  try {
    const top = self.top as HostWindow | null
    if (!top || top === self.self) return local()
    const doc = top.document
    const nav = top.navigator
    if (!doc || !nav || typeof doc.createElement !== 'function') return local()
    return {
      where: 'top',
      win: top,
      document: doc,
      session: nav.mediaSession,
      Metadata: top.MediaMetadata,
      url: top.URL,
      Blob: top.Blob ?? Blob,
      navigator: nav,
    }
  } catch {
    return local()
  }
}

export interface CarButtonsPlayer {
  title: string
  artist: string
  album?: string
  /** A picture for the card, or null. */
  artwork?: () => Promise<Blob | null>
  paused(): boolean
  play(): void
  pause(): void
  seekBy(seconds: number): void
  /** To a position in the video, in seconds. */
  seekTo(seconds: number): void
  /** A press that came from the car was carried out (never one on the screen). */
  onPress?(press: CarPress): void
  /** Where the video is, for the card's progress bar. */
  position?(): VideoPosition
}

/** One Media Session action as the browser gave it. */
export interface CarAction {
  name: string
  at: number
  seekTime?: number
  seekOffset?: number
  fastSeek?: boolean
  /** A `seekto` taken as "previous" (car-seekto.ts). */
  asPrevious?: boolean
}

/** What the loop and the Media Session did, for one photo of the stats panel in the
 * car. No credentials: names, states, counts and times only. */
export interface CarMediaDiag {
  on: boolean
  /** navigator.mediaSession exists (in the host page). */
  session: boolean
  /** The page runs inside another page (Emby's layer). */
  framed: boolean
  /** Where the loop and session live: the top page (same origin) or this frame. */
  host: 'top' | 'frame'
  /** Whose metadata the session holds right now (read live): ours, someone else's (Emby's
   * own player: its title in `otherTitle`), or none. */
  metadata: 'ours' | 'other' | 'none'
  otherTitle?: string
  /** The last play(): not tried yet, waiting, resolved, or the rejection's error name. */
  play: 'none' | 'pending' | 'ok' | string
  /** The loop element's paused state (undefined before it exists). */
  elPaused?: boolean
  /** Media Session actions received: count per action, and the last few, newest first. */
  actions: Record<string, number>
  log: readonly CarAction[]
  /** The playbackState we last declared. */
  state: MediaSessionPlaybackState | 'unset'
  /** Unasked pauses of the loop, and the re-plays they got. */
  carPauses: number
  replays: number
  /** The position state last set (the card's progress bar), or why there's none. */
  position?: PositionDiag
  /** "Use the microphone" is off: car-mic.ts isn't touched. */
  micOff?: boolean
  /** The microphone (car-mic.ts), once the switch was first turned on. */
  micPerm?: MicDiag['micPerm']
  mic?: MicDiag['mic']
  micOpen?: boolean
  micOpenedAt?: number
  micClosedAt?: number
}

/** Kept on the top window: the element, and the listeners the last page added to it (so
 * a page that died without detaching can't keep driving it). */
interface TopLoop {
  el: HTMLAudioElement
  listeners: [string, EventListener][]
}

export interface CarButtonsOptions {
  now?: () => number
  /** The page's window, for tests (its `top` decides the host). */
  self?: Pick<Window, 'top' | 'self'>
  /** "Use the microphone" (default off); changed later with useMic(). */
  mic?: boolean
}

export function createCarButtons(player: CarButtonsPlayer, opts: CarButtonsOptions = {}) {
  const now = opts.now ?? Date.now
  const host = carMediaHost(opts.self)
  const session = host.session
  const position = createPositionReporter(session)
  let el: HTMLAudioElement | null = null
  let listeners: [string, EventListener][] = []
  let on = false
  let ours = false // a pause we asked for (switching off, leaving), not the car's
  let detached = false // left the page (Back, pagehide): hands off everything
  let replayTimer: ReturnType<typeof setTimeout> | undefined
  let reassertTimers: ReturnType<typeof setTimeout>[] = []
  let art: Promise<string | null> | undefined
  let artSrc: string | null | undefined // art, once it's there
  let localLoop: TopLoop | undefined
  // The microphone, opened (never read) in the page that holds the session: the top page
  // under Emby's layer, else this one. Made at the first start() that uses it: with the
  // switch never on, or "Use the microphone" off, nothing about it is touched at all.
  let mic: ReturnType<typeof createMicHold> | undefined
  let micUsed = opts.mic ?? false
  /** Made here, it reads the permission (no prompt), so a denied one is known before any tap. */
  const micHold = () => (mic ??= createMicHold(host.navigator as MicNavigator, { now }))
  const topStore = host.win as unknown as Record<string, TopLoop | undefined> | null
  const kept = () => (topStore ? topStore[TOP_LOOP_KEY] : localLoop)
  const keep = (loop: TopLoop) => (topStore ? (topStore[TOP_LOOP_KEY] = loop) : (localLoop = loop))
  const replayTimes: number[] = []
  const diag: Omit<CarMediaDiag, 'metadata'> = {
    on: false,
    session: !!session,
    framed: (() => {
      try {
        const self = opts.self ?? globalThis
        return self.top !== self.self
      } catch {
        return true
      }
    })(),
    host: host.where,
    play: 'none',
    actions: {},
    log: [],
    state: 'unset',
    carPauses: 0,
    replays: 0,
  }

  const isRestart = createRestartDetector()

  const toggle = () => {
    const kind = player.paused() ? 'play' : 'pause'
    player[kind]()
    player.onPress?.({ kind })
  }

  const skip = (seconds: number) => {
    player.seekBy(seconds)
    player.onPress?.({ kind: 'skip', seconds })
  }

  function listen(type: string, fn: EventListener) {
    el!.addEventListener(type, fn)
    listeners.push([type, fn])
  }

  function element() {
    if (el) return el
    const loop = kept()
    if (loop) {
      el = loop.el
      // A layer that died without detaching left its listeners: they'd call a dead page.
      for (const [type, fn] of loop.listeners) el.removeEventListener(type, fn)
    } else {
      el = host.document.createElement('audio')
      el.loop = true
      el.volume = 1
      el.muted = false
      el.src = host.url.createObjectURL(new host.Blob([toneBytes()], { type: 'audio/wav' }))
    }
    listeners = []
    listen('play', () => assert()) // Emby's page may have taken the session meanwhile
    listen('pause', () => {
      if (ours || !on || detached) return
      // The car pausing the element itself is a press of its button too.
      diag.carPauses++
      toggle()
      replayLater()
    })
    keep({ el, listeners })
    return el
  }

  /** Opens the microphone, synchronously in the caller's tap, when it's due: switching on
   * asks unless the browser says denied; any other tap only while it isn't open or being
   * asked and hasn't failed on this page. */
  function holdMic(m: NonNullable<typeof mic>, switched: boolean) {
    if (switched ? m.dueOnSwitch() : m.dueOnTap()) m.holdMic(assert)
    else m.tapWhileAsked(assert)
  }

  function replayLater() {
    const t = now()
    while (replayTimes.length && t - replayTimes[0] >= REPLAY_WINDOW_MS) replayTimes.shift()
    if (replayTimes.length >= REPLAY_MAX || replayTimer !== undefined) return
    replayTimes.push(t)
    replayTimer = setTimeout(() => {
      replayTimer = undefined
      if (!on || detached || !el?.paused) return
      diag.replays++
      play()
    }, REPLAY_DELAY_MS)
  }

  function artwork() {
    // Fetched once: describe() runs on every re-assert.
    art ??= (async () => {
      const blob = await player.artwork?.().catch(() => null)
      // A data: URL: the browser loads it by itself, and no token goes into a URL.
      artSrc = (blob && (await dataUrl(blob).catch(() => null))) || null
      return artSrc
    })()
    return art
  }

  async function describe() {
    if (!session || !host.Metadata) return
    const info = { title: player.title, artist: player.artist, album: player.album ?? '' }
    session.metadata = new host.Metadata(artSrc ? { ...info, artwork: [{ src: artSrc }] } : info)
    if (artSrc !== undefined) return
    const src = await artwork()
    if (src && on && !detached) session.metadata = new host.Metadata({ ...info, artwork: [{ src }] })
  }

  function received(name: string, d: Partial<MediaSessionActionDetails> = {}): CarAction {
    diag.actions[name] = (diag.actions[name] ?? 0) + 1
    const entry: CarAction = { name, at: now() }
    if (d.seekTime != null) entry.seekTime = d.seekTime
    if (d.seekOffset != null) entry.seekOffset = d.seekOffset
    if (d.fastSeek != null) entry.fastSeek = d.fastSeek
    diag.log = [entry, ...diag.log].slice(0, LOG_MAX)
    return entry
  }

  function action(name: string, run: (d: MediaSessionActionDetails) => void): MediaSessionActionHandler {
    return (d) => {
      received(name, d)
      run(d)
    }
  }

  /** The card's bar, or its "previous" (car-seekto.ts). */
  const seekTo: MediaSessionActionHandler = (d) => {
    const entry = received('seekto', d)
    if (d.seekTime == null || !Number.isFinite(d.seekTime)) return
    const from = player.position?.().position
    if (isRestart(d, from, entry.at)) {
      entry.asPrevious = true
      skip(-SEEK_S)
      return
    }
    player.seekTo(d.seekTime)
    player.onPress?.({ kind: 'seek', to: d.seekTime, back: d.seekTime < (from ?? 0) })
  }

  function handlers(set: boolean) {
    if (!session) return
    const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', action('play', toggle)], // all the car's button sends
      ['pause', action('pause', toggle)],
      ['stop', action('stop', () => {
        player.pause()
        player.onPress?.({ kind: 'pause' })
      })],
      ['seekbackward', action('seekbackward', (d) => skip(-(d.seekOffset ?? SEEK_S)))],
      ['seekforward', action('seekforward', (d) => skip(d.seekOffset ?? SEEK_S))],
      ['previoustrack', action('previoustrack', () => skip(-SEEK_S))],
      ['nexttrack', action('nexttrack', () => skip(SEEK_S))],
      ['seekto', seekTo],
    ]
    for (const [name, handler] of actions) {
      try {
        session.setActionHandler(name, set ? handler : null)
      } catch {
        // an action this browser doesn't know
      }
    }
  }

  function declare(state: MediaSessionPlaybackState) {
    diag.state = state
    if (session) session.playbackState = state
  }

  /** The session is ours to set: switched on, on this page, and the loop plays. */
  const holding = () => on && !detached && !!el && !el.paused && diag.play === 'ok'

  function syncPosition() {
    const at = holding() && player.position?.()
    if (at) position.set(at)
  }

  /** Metadata, handlers, 'playing' and the position, once the loop plays. */
  function assert() {
    if (!holding()) return
    handlers(true)
    declare('playing')
    syncPosition()
    void describe()
  }

  function clearTimers() {
    clearTimeout(replayTimer)
    replayTimer = undefined
    reassertTimers.forEach(clearTimeout)
    reassertTimers = []
  }

  /** play(), synchronously: inside a tap, the call must not wait for anything first. */
  function play() {
    const audio = element()
    diag.play = 'pending'
    let p: Promise<void> | undefined
    try {
      p = audio.play()
    } catch (e) {
      diag.play = (e as Error)?.name || 'Error'
      return Promise.resolve()
    }
    return Promise.resolve(p).then(
      () => {
        diag.play = 'ok'
        if (!on || detached) {
          ours = true
          audio.pause()
          return
        }
        assert()
        // Emby's held playback may still set the session after us.
        if (!reassertTimers.length) reassertTimers = REASSERT_MS.map((ms) => setTimeout(assert, ms))
      },
      (e: unknown) => {
        diag.play = (e as Error)?.name || 'Error'
      },
    )
  }

  // Another media element stopping may have taken the session: take it back. In the
  // top page too (Emby's own player), when that's where the session is.
  const reclaim = (e: Event) => {
    const t = e.target as Element | null
    if (t !== el && (t?.localName === 'video' || t?.localName === 'audio')) assert()
  }
  const watched = [...new Set([globalThis.document, host.document].filter(Boolean))]
  for (const doc of watched) {
    doc.addEventListener('ended', reclaim, true)
    doc.addEventListener('pause', reclaim, true)
  }

  function metadataNow(): Pick<CarMediaDiag, 'metadata' | 'otherTitle'> {
    try {
      const m = session?.metadata
      if (!m) return { metadata: 'none' }
      if (m.title === player.title && m.album === (player.album ?? '')) return { metadata: 'ours' }
      return { metadata: 'other', otherTitle: m.title.slice(0, 40) }
    } catch {
      return { metadata: 'none' }
    }
  }

  return {
    get on() {
      return on
    },
    diag(): Readonly<CarMediaDiag> {
      return { ...diag, ...metadataNow(), ...mic?.diag(), micOff: !micUsed, on, elPaused: el?.paused, position: position.last, actions: { ...diag.actions } }
    },
    /** Starts the loop, and holds the microphone open. Without a tap on the page yet, the
     * browser may refuse play(): call again from a tap (synchronously in its handler).
     * Returns once play() settled. `switched`: the viewer just turned the switch on.
     * `tap`: called in a tap. Neither (the page loading): the microphone is opened only
     * if its permission is already granted. */
    start({ switched = false, tap = false }: { switched?: boolean; tap?: boolean } = {}): Promise<void> {
      on = true
      if (detached) return Promise.resolve()
      ours = false
      const m = micUsed ? micHold() : undefined
      const audio = element()
      let started = Promise.resolve()
      if (audio.paused && diag.play !== 'pending') started = play()
      else if (!audio.paused) {
        diag.play = 'ok' // kept playing from before (another layer): ours from now on
        assert()
      }
      // Right after the loop's play(), in the same tap: nothing awaited before either.
      if (m && (switched || tap)) holdMic(m, switched)
      else m?.openIfGranted(assert)
      return started
    },
    /** "Use the microphone", in the viewer's tap. Off: closed at once (one still being
     * asked for closes on arrival), and not touched again. On: asked for like switching on. */
    useMic(use: boolean) {
      micUsed = use
      if (!use) mic?.releaseMic()
      else if (on && !detached) holdMic(micHold(), true)
    },
    get micUsed() {
      return micUsed
    },
    stop() {
      on = false
      ours = true
      clearTimers()
      el?.pause()
      mic?.releaseMic()
      handlers(false)
      if (session) session.metadata = null
      position.clear()
      declare('none')
    },
    /** The video started or paused: the card keeps saying 'playing' (Chrome shows
     * controls only for a playing session), so this only sets everything again. */
    sync() {
      assert()
    },
    /** The video jumped, or waits for data: only the progress bar changes. */
    syncPosition,
    /** Leaving (Back, pagehide): pause the loop, take our listeners off it, close the
     * microphone, clear the session. Our functions die with this page; the element, the
     * session and the microphone's tracks may not. Idempotent. */
    detach() {
      if (detached) return
      detached = true
      ours = true
      clearTimers()
      mic?.releaseMic() // its tracks live in the top page: stopped before the layer goes
      try {
        el?.pause()
        for (const [type, fn] of listeners) el?.removeEventListener(type, fn)
        const loop = kept()
        if (loop?.listeners === listeners) loop.listeners = []
        listeners = []
        for (const doc of watched) {
          doc.removeEventListener('ended', reclaim, true)
          doc.removeEventListener('pause', reclaim, true)
        }
        handlers(false)
        if (session) {
          session.metadata = null
          session.playbackState = 'none'
        }
        position.clear()
      } catch {
        // the top page went first
      }
      diag.state = 'none'
      el = null
    },
    /** Back from the back/forward cache: like a page load (the microphone's permission is
     * read again, and opens it only if granted; else the next tap does). */
    revive() {
      if (!detached) return
      detached = false
      if (micUsed) mic?.newPage()
      else mic = undefined // closed already; used again, it starts afresh
      for (const doc of watched) {
        doc.addEventListener('ended', reclaim, true)
        doc.addEventListener('pause', reclaim, true)
      }
      if (on) void this.start()
    },
  }
}
