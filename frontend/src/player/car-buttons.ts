/** Optional (off by default, a switch in the settings sheet): the car's media card and its
 * play/pause button. The player has no media element (canvas + Web Audio), and a car
 * browser shows its media card only for an <audio> that is audibly playing. So this
 * plays a hidden 10 s loop of a tone nobody hears (25 Hz at −60 dBFS: an all-zero
 * file counts as silent) and puts the page's Media Session on it.
 *
 * muxtower's recipe, which shows the card in a Tesla (Chromium 148):
 * - play() is called synchronously inside a tap; metadata and handlers only once it
 *   resolved (set before, the car didn't pick them up).
 * - playbackState stays 'playing' the whole time the switch is on, whatever the video
 *   does: Chrome offers controls only for a session that plays.
 * - Every handler is set (play, pause, stop, previous/next too, which show greyed);
 *   the card's button only ever sends "play", so play and pause both toggle.
 * - Metadata, state and handlers are set again when another media element on the page
 *   stops, since Chrome may hand the session away and back.
 * - The car pausing the loop itself is a press too; the loop is played again 300 ms
 *   later, at most 5 times in 30 s.
 * - One element for the page's life (a new one per piece lost the presses).
 *
 * Chrome gives a tab one media session: the top page's. On the Emby car host the player
 * is an iframe layer over Emby's own page (same origin), and a session set in the
 * iframe never reached the card. So when the top document is reachable (same origin,
 * found by touching it, never by hostname), the loop and the session live there: the
 * element made with the top's document and URL (a blob: URL dies with the document
 * that made it), metadata with its MediaMetadata, and one element kept on the top
 * window across hand-offs (`__bsfCarLoop`; Emby's page never reloads). A tap in the
 * iframe activates its ancestors too, so play() inside the tap still works. The
 * handlers are this page's functions, so `detach()` (Back, pagehide) pauses the
 * element, removes our listeners and clears the session, or the tone would play on
 * under Emby's page. Emby's web app sets the session for its own player, so ours is
 * set again after play(), on the element's 'play', 0.5, 2 and 5 s after it started
 * and on every video play/pause.
 * Cross-origin top (the hosted player) or a top-level page: all of it stays here.
 *
 * What happened is kept in `diag` for the stats panel: we can't see the car's side. */

const KEY = 'backseatfin:car-buttons'
const RATE = 8000
const SECONDS = 10
const HZ = 25 // RATE / HZ whole samples per period: the loop joins without a click
const AMPLITUDE = Math.round(32767 * 10 ** (-60 / 20))
const SEEK_S = 10
const REPLAY_DELAY_MS = 300
const REPLAY_MAX = 5
const REPLAY_WINDOW_MS = 30_000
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

/** The loop's bytes: a 16-bit mono WAV. */
function toneBytes(): ArrayBuffer {
  const samples = RATE * SECONDS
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
  v.setUint32(24, RATE, true)
  v.setUint32(28, RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  text(36, 'data')
  v.setUint32(40, samples * 2, true)
  for (let i = 0; i < samples; i++) v.setInt16(44 + i * 2, Math.round(AMPLITUDE * Math.sin((2 * Math.PI * HZ * i) / RATE)), true)
  return buf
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
  url: Pick<typeof URL, 'createObjectURL'>
  Blob: typeof Blob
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
  tries: number
  /** The loop element's paused state (undefined before it exists). */
  elPaused?: boolean
  /** The element's own play/pause events (ms, Date.now()). */
  lastPlayAt?: number
  lastPauseAt?: number
  /** Media Session actions received: count per action, and the last one. */
  actions: Record<string, number>
  lastAction?: { name: string; at: number }
  /** The playbackState we last declared. */
  state: MediaSessionPlaybackState | 'unset'
  /** Unasked pauses of the loop, and the re-plays they got. */
  carPauses: number
  replays: number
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
}

export function createCarButtons(player: CarButtonsPlayer, opts: CarButtonsOptions = {}) {
  const now = opts.now ?? Date.now
  const host = carMediaHost(opts.self)
  const session = host.session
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
    tries: 0,
    actions: {},
    state: 'unset',
    carPauses: 0,
    replays: 0,
  }

  const toggle = () => (player.paused() ? player.play() : player.pause())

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
    listen('play', () => {
      diag.lastPlayAt = now()
      assert() // Emby's page may have taken the session meanwhile
    })
    listen('pause', () => {
      diag.lastPauseAt = now()
      if (ours || !on || detached) return
      // The car pausing the element itself is a press of its button too.
      diag.carPauses++
      toggle()
      replayLater()
    })
    keep({ el, listeners })
    return el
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

  function action(name: string, run: () => void): MediaSessionActionHandler {
    return () => {
      diag.actions[name] = (diag.actions[name] ?? 0) + 1
      diag.lastAction = { name, at: now() }
      run()
    }
  }

  function handlers(set: boolean) {
    if (!session) return
    const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', action('play', toggle)], // all the car's button sends
      ['pause', action('pause', toggle)],
      ['stop', action('stop', () => player.pause())],
      ['seekbackward', (d) => action('seekbackward', () => player.seekBy(-(d.seekOffset ?? SEEK_S)))(d)],
      ['seekforward', (d) => action('seekforward', () => player.seekBy(d.seekOffset ?? SEEK_S))(d)],
      ['previoustrack', action('previoustrack', () => player.seekBy(-SEEK_S))],
      ['nexttrack', action('nexttrack', () => player.seekBy(SEEK_S))],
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

  /** Metadata, handlers and 'playing', once the loop plays. */
  function assert() {
    if (!on || detached || !el || el.paused || diag.play !== 'ok') return
    handlers(true)
    declare('playing')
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
    diag.tries++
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
      return { ...diag, ...metadataNow(), on, elPaused: el?.paused, actions: { ...diag.actions } }
    },
    /** Starts the loop. Without a tap on the page yet, the browser refuses: call again
     * from a tap (synchronously in its handler). Returns once play() settled. */
    start(): Promise<void> {
      on = true
      if (detached) return Promise.resolve()
      ours = false
      const audio = element()
      if (diag.play === 'pending') return Promise.resolve()
      if (!audio.paused) {
        // Kept playing from before (another layer): ours from now on.
        diag.play = 'ok'
        assert()
        return Promise.resolve()
      }
      return play()
    },
    stop() {
      on = false
      ours = true
      clearTimers()
      el?.pause()
      handlers(false)
      if (session) session.metadata = null
      declare('none')
    },
    /** The video started or paused: the card keeps saying 'playing' (Chrome shows
     * controls only for a playing session), so this only sets everything again. */
    sync() {
      assert()
    },
    /** Leaving (Back, pagehide): pause the loop, take our listeners off it, clear the
     * session. Our functions die with this page; the element and session may not.
     * Idempotent. */
    detach() {
      if (detached) return
      detached = true
      ours = true
      clearTimers()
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
      } catch {
        // the top page went first
      }
      diag.state = 'none'
      el = null
    },
    /** Back from the back/forward cache: the next start() (a tap) picks up again. */
    revive() {
      if (!detached) return
      detached = false
      for (const doc of watched) {
        doc.addEventListener('ended', reclaim, true)
        doc.addEventListener('pause', reclaim, true)
      }
      if (on) void this.start()
    },
  }
}
