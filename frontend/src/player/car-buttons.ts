import defaultClipUrl from './assets/car-clip.mp3'
import { createMicHold, type MicDiag, type MicMode, type MicNavigator } from './car-mic'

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
 * EXPERIMENT, the audible kick (`kick: true`): muxtower's card sessions all began with a
 * real, audible clip on a media element, ours only ever with the −60 dBFS loop. So a
 * short soft chime (0.4 s, 523 Hz, −20 dBFS peak, 40 ms fades) plays on a second
 * element in the same realm as the loop: when the switch is turned on, and with the
 * loop's first play() after each page load or hand-off until one kick has played. Its
 * play() goes right after the loop's, both synchronously in the tap. A second element
 * (one per page, never re-pointed) rather than swapping the loop's src: the loop stays
 * the one element the session has always seen (#11: a new loop element lost presses).
 * The kick plays alongside the loop, never instead: a pause of the loop while a kick is
 * pending or playing is counted (`pausedByKick`), not taken as a press, and the loop is
 * played again once the kick is over.
 *
 * The kick was heard in the car and the card still didn't come (1.2.3). Chromium gives
 * media controls only to sound of at least 5 s (kMinimumDurationForContent), so the
 * length is a debug preset (`establish()`, the settings sheet while Stats is on): 0.4 s
 * as before (−20 dBFS, 40 ms fades), 1/2/3/5 s (−26 dBFS, 250 ms fades), or the audible
 * loop: the silent loop goes on and a second looping element plays a low C4 (262 Hz,
 * −36 dBFS) beside it, rather than turning up or re-pointing the loop itself (a src swap
 * fires pause/play, which count as presses; #11). Picking a preset plays it in that tap;
 * the triggers above use the chosen one. Leaving "loop", switching off or leaving the
 * page silences it.
 *
 * EXPERIMENT, the real clip (preset `clip`): even 5 s of WAV and the audible loop brought
 * no card (1.2.4). muxtower's card only ever came in a page where a real encoded mp3 (a
 * few seconds of speech) had played at least once, not necessarily still playing. So
 * this preset plays `assets/car-clip.mp3` (a 3 s chime made with ffmpeg + libmp3lame, see
 * assets/README.md), once per page: on the tap that unlocks the loop and on switching on,
 * beside the −60 dBFS loop, on its own element in the loop's realm. An explicit pick in
 * the settings sheet always plays it again. Its bytes are fetched ahead (start(), or at
 * creation with the preset chosen) and wrapped in the host realm's Blob and URL, so the
 * element has its src before the tap: play() stays synchronous in the gesture. Not loaded
 * yet at a tap = counted (`clipEarly`) and tried again on the next tap. After it, the
 * loop, metadata and handlers behave as before.
 *
 * EXPERIMENT, the microphone (presets `mic-2s` and `mic-hold`; car-mic.ts, read its
 * header): the real clip brought no card either (1.2.5), and muxtower's card shows only
 * in its Live mode, which holds the microphone. So these presets also OPEN the microphone
 * in the host page (only opened, then every track stopped: never read, recorded or sent):
 * for 2 s, or while the switch is on. On the unlocking tap (once per page; 'hold' again on
 * switching on) and on every explicit pick unless the permission is denied. The loop,
 * metadata and handlers go on as before, and are set again once it's granted.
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
// The kick: audible on purpose, soft. Its length is a debug preset (see loadKick).
const KICK_RATE = 16000
const KICK_HZ = 523.25 // C5
/** The 0.4 s kick (#13): −20 dBFS peak (≈ −23 dBFS RMS), 40 ms fades. */
const KICK_SHORT = { dbfs: -20, fadeS: 0.04 }
/** 1 s and longer: 6 dB softer and slower fades, so seconds of it aren't harsh. */
const KICK_LONG = { dbfs: -26, fadeS: 0.25 }
/** The audible loop (last resort): a low C4 at −36 dBFS, 10 s of whole periods (262 Hz
 * × 10 s), so it joins without a click and needs no fades. */
const AUDIBLE_HZ = 262
const AUDIBLE_DBFS = -36
/** The kick's length presets, in seconds, or the audible loop. Debug: picked in the
 * settings sheet while Stats is on, to find what the car's media card needs. */
export const KICK_PRESETS = ['0.4', '1', '2', '3', '5', 'loop', 'clip', 'mic-2s', 'mic-hold'] as const
export type KickPreset = (typeof KICK_PRESETS)[number]
/** The presets that open the microphone (car-mic.ts), and for how long. */
const MIC_MODE: Partial<Record<KickPreset, MicMode>> = { 'mic-2s': '2s', 'mic-hold': 'hold' }
type ToneKick = Exclude<KickPreset, 'clip' | 'mic-2s' | 'mic-hold'>
export const DEFAULT_KICK: KickPreset = '0.4'
const KICK_KEY = 'backseatfin:car-kick'
/** The real clip's type: an encoded mp3, never a generated WAV. */
export const CLIP_TYPE = 'audio/mpeg'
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

const amplitude = (dbfs: number) => Math.round(32767 * 10 ** (dbfs / 20))

/** A kick's bytes: a sine with raised-cosine fades in and out (no click). */
function kickBytes(seconds: number): ArrayBuffer {
  const { dbfs, fadeS } = seconds < 1 ? KICK_SHORT : KICK_LONG
  const peak = amplitude(dbfs)
  const n = Math.round(KICK_RATE * seconds)
  const fade = Math.round(KICK_RATE * fadeS)
  return wavBytes(KICK_RATE, n, (i) => {
    const edge = Math.min(i, n - 1 - i)
    const gain = edge >= fade ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * edge) / fade)
    return peak * gain * Math.sin((2 * Math.PI * KICK_HZ * i) / KICK_RATE)
  })
}

/** The audible loop's bytes. */
function audibleBytes(): ArrayBuffer {
  const peak = amplitude(AUDIBLE_DBFS)
  return wavBytes(KICK_RATE, KICK_RATE * SECONDS, (i) => peak * Math.sin((2 * Math.PI * AUDIBLE_HZ * i) / KICK_RATE))
}

/** A kick as a WAV blob. */
export function kickWav(seconds = 0.4): Blob {
  return new Blob([kickBytes(seconds)], { type: 'audio/wav' })
}

/** The audible loop as a WAV blob. */
export function audibleWav(): Blob {
  return new Blob([audibleBytes()], { type: 'audio/wav' })
}

/** The audible-start choice is debug: shown only with the experiment on, the switch on
 * and Stats open (the nerd switch, whose car media line shows what a pick did). */
export function kickChoiceShown({ experiment, carButtons, stats }: { experiment: boolean; carButtons: boolean; stats: boolean }) {
  return experiment && carButtons && stats
}

export function loadKick(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): KickPreset {
  try {
    const v = storage?.getItem(KICK_KEY)
    return KICK_PRESETS.includes(v as KickPreset) ? (v as KickPreset) : DEFAULT_KICK
  } catch {
    return DEFAULT_KICK
  }
}

export function saveKick(v: KickPreset, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage) {
  try {
    if (v === DEFAULT_KICK) storage?.removeItem(KICK_KEY)
    else storage?.setItem(KICK_KEY, v)
  } catch {
    // remembered for this page only
  }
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
  /** The host page's navigator and matchMedia, read live for the stats. */
  navigator: Navigator | undefined
  matchMedia: ((query: string) => MediaQueryList) | undefined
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
    matchMedia: typeof globalThis.matchMedia === 'function' ? (q) => globalThis.matchMedia(q) : undefined,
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
      matchMedia: typeof top.matchMedia === 'function' ? (q) => top.matchMedia(q) : undefined,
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
  /** The element's own play/pause events (ms, Date.now()), and how many of each. */
  lastPlayAt?: number
  lastPauseAt?: number
  loopPlays?: number
  loopPauses?: number
  /** Pauses of the loop not taken as a car press, by why: our own pause (switching off,
   * leaving), the switch off, the page left. */
  ignoredPauses?: Partial<Record<PauseIgnored, number>>
  /** Pauses of the loop while a kick was pending or playing (the kick must never pause
   * it; one that does is played again once the kick is over, not taken as a press). */
  pausedByKick?: number
  /** Media Session actions received: count per action, and the last one. */
  actions: Record<string, number>
  lastAction?: { name: string; at: number }
  /** The playbackState we last declared. */
  state: MediaSessionPlaybackState | 'unset'
  /** Unasked pauses of the loop, and the re-plays they got. */
  carPauses: number
  replays: number
  /** The host page runs as an installed app (display-mode: standalone), or in a tab;
   * undefined when it can't tell. Read live. */
  standalone?: boolean
  /** navigator.userActivation.hasBeenActive of the host page, read live (undefined: no
   * such API). */
  activated?: boolean
  /** The audible start's preset: its length in seconds, or the audible loop. */
  kickLen?: KickPreset
  /** The audible kick (experiment): never tried, waiting, played, or the error name. */
  kick?: 'never' | 'pending' | 'ok' | string
  kicks?: number
  /** When the last kick's play() resolved (ms, Date.now()). */
  kickAt?: number
  /** The real clip (experiment): its bytes not asked for yet, loading, ready, or failed. */
  clipLoad?: 'none' | 'loading' | 'ready' | 'failed'
  /** Its last play(): not tried, waiting, played, or the rejection's error name. */
  clipPlay?: 'none' | 'pending' | 'ok' | string
  /** When its play() resolved (ms, Date.now()). */
  clipAt?: number
  /** Times it was due (a tap, or the load's try) before it was loaded; the next tap
   * tries again. */
  clipEarly?: number
  /** The microphone (experiment, car-mic.ts): only with `kick`. */
  micPerm?: MicDiag['micPerm']
  mic?: MicDiag['mic']
  micOpen?: boolean
  micOpenedAt?: number
  micClosedAt?: number
}

export type PauseIgnored = 'ours' | 'off' | 'detached'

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
  /** Experiment: play the audible kick (see the header). Off unless asked. */
  kick?: boolean
  /** The kick's length, or the audible loop (debug; `loadKick()`). Default 0.4 s. */
  kickPreset?: KickPreset
  /** The real clip's URL (the bundled mp3) and how its bytes are fetched; for tests. */
  clipUrl?: string
  fetchClip?: (url: string) => Promise<ArrayBuffer>
}

const fetchBytes = async (url: string) => {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.arrayBuffer()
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
  let preset: KickPreset = opts.kickPreset ?? DEFAULT_KICK
  // One element per length, made at its first kick, never re-pointed; and the audible loop.
  let clips = new Map<KickPreset, HTMLAudioElement>()
  let kickListeners: [HTMLAudioElement, string, EventListener][] = []
  let kicked = false // a kick played on this page (load or hand-off)
  let resumeAfterKick = false // a kick paused the loop: play it again once the kick ends
  let clipLoading: Promise<void> | undefined
  let clipDone = false // the real clip played on this page
  let clipWanted = false // a trigger came before its bytes: play it at the next tap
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
    kick: 'never',
    kicks: 0,
    kickLen: preset,
    loopPlays: 0,
    loopPauses: 0,
    ignoredPauses: {},
    pausedByKick: 0,
    ...(opts.kick ? { clipLoad: 'none' as const, clipPlay: 'none', clipEarly: 0 } : {}),
  }

  // The microphone, opened (never read) in the page that holds the session: the top page
  // under Emby's layer (where muxtower holds it too), else this one.
  const mic = opts.kick ? createMicHold(host.navigator as MicNavigator, { now }) : undefined

  const toggle = () => (player.paused() ? player.play() : player.pause())
  if (preset === 'clip') loadClip() // ready before the first tap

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
      diag.loopPlays!++
      assert() // Emby's page may have taken the session meanwhile
    })
    listen('pause', () => {
      diag.lastPauseAt = now()
      diag.loopPauses!++
      const byKick = kickActive()
      if (byKick) diag.pausedByKick!++
      const why: PauseIgnored | null = ours ? 'ours' : !on ? 'off' : detached ? 'detached' : null
      if (why) {
        diag.ignoredPauses![why] = (diag.ignoredPauses![why] ?? 0) + 1
        return
      }
      if (byKick) {
        // Not the car's button: the browser gave the kick the sound. The loop goes on
        // when the kick is over.
        resumeAfterKick = true
        return
      }
      // The car pausing the element itself is a press of its button too.
      diag.carPauses++
      toggle()
      replayLater()
    })
    keep({ el, listeners })
    return el
  }

  /** A kick of this length's element (or the audible loop's): in the loop's realm, one
   * per length per page, made at its first kick. */
  function clipElement(p: ToneKick) {
    const made = clips.get(p)
    if (made) return made
    const loops = p === 'loop'
    const bytes = loops ? audibleBytes() : kickBytes(Number(p))
    return clipOf(p, bytes, 'audio/wav', loops)
  }

  /** An element for these bytes in the loop's realm (its Blob and URL: a blob: URL dies
   * with the document that made it), told to us when it ends or pauses. */
  function clipOf(p: KickPreset, bytes: ArrayBuffer, type: string, loops = false) {
    const audio = host.document.createElement('audio')
    audio.loop = loops
    audio.volume = 1
    audio.muted = false
    audio.preload = 'auto'
    audio.src = host.url.createObjectURL(new host.Blob([bytes], { type }))
    // Over: the loop is the session's only sound again; say so, and play it again if the
    // kick took the sound from it.
    const over: EventListener = () => {
      if (resumeAfterKick && on && !detached && el?.paused) void play()
      resumeAfterKick = false
      assert()
    }
    const types = loops ? ['pause'] : ['ended', 'pause']
    for (const type of types) {
      audio.addEventListener(type, over)
      kickListeners.push([audio, type, over])
    }
    clips.set(p, audio)
    return audio
  }

  /** A kick (not the audible loop) is waiting for play() or playing. */
  function kickActive() {
    if (diag.kick === 'pending') return true
    for (const [p, audio] of clips) if (p !== 'loop' && !audio.paused) return true
    return false
  }

  /** The audible kick's play(), synchronously (called in the same tap as the loop's). It
   * plays alongside the loop, never instead of it. Another preset's sound stops first. */
  function kick(explicit = false) {
    for (const [p, other] of clips) if (p !== preset) other.pause()
    if (preset === 'clip') return playClip(explicit)
    const micMode = MIC_MODE[preset]
    if (micMode) {
      if (!explicit || mic?.dueOnPick()) mic?.holdMic(micMode, assert) // synchronously, in the tap
      return
    }
    const audio = clipElement(preset as ToneKick)
    diag.kicks!++
    diag.kick = 'pending'
    let p: Promise<void> | undefined
    try {
      p = audio.play()
    } catch (e) {
      diag.kick = (e as Error)?.name || 'Error'
      return
    }
    void Promise.resolve(p).then(
      () => {
        diag.kick = 'ok'
        diag.kickAt = now()
        kicked = true
        if (!on || detached) audio.pause()
      },
      (e: unknown) => {
        diag.kick = (e as Error)?.name || 'Error'
      },
    )
  }

  /** Fetches the real clip's bytes once and gives them an element in the loop's realm. */
  function loadClip() {
    if (!opts.kick || clipLoading || clips.has('clip')) return
    diag.clipLoad = 'loading'
    const load = (opts.fetchClip ?? fetchBytes)(opts.clipUrl ?? defaultClipUrl)
    clipLoading = load.then(
      (bytes) => {
        clipLoading = undefined
        if (detached) {
          diag.clipLoad = 'none' // left meanwhile; a revive asks again
          return
        }
        clipOf('clip', bytes, CLIP_TYPE)
        diag.clipLoad = 'ready'
      },
      () => {
        clipLoading = undefined
        diag.clipLoad = 'failed'
      },
    )
  }

  /** The real clip's play(), synchronously in the tap. Not loaded yet: counted, and the
   * next tap tries again (`clipWanted`). */
  function playClip(explicit: boolean) {
    const audio = clips.get('clip')
    if (!audio) {
      clipWanted = true
      diag.clipEarly!++
      loadClip() // a failed load gets another go
      return
    }
    clipWanted = false
    if (!explicit && !audio.paused) return // playing already (pointerdown, then click)
    diag.clipPlay = 'pending'
    let p: Promise<void> | undefined
    try {
      if (!audio.paused) audio.pause() // an explicit pick while it plays: from the start
      audio.currentTime = 0
      p = audio.play()
    } catch (e) {
      diag.clipPlay = (e as Error)?.name || 'Error'
      return
    }
    void Promise.resolve(p).then(
      () => {
        diag.clipPlay = 'ok'
        diag.clipAt = now()
        clipDone = true
        if (!on || detached) audio.pause()
      },
      (e: unknown) => {
        diag.clipPlay = (e as Error)?.name || 'Error'
      },
    )
  }

  /** Whether start() kicks: the real clip until it has played once on this page (or a
   * tap found it unloaded); the WAV kicks on switching on and until one played. */
  function kickDue(switched: boolean, tap: boolean) {
    if (!opts.kick) return false
    if (MIC_MODE[preset]) return (tap || switched) && !!mic?.dueOnTap(switched && preset === 'mic-hold')
    if (preset === 'clip') return (!clipDone || clipWanted) && diag.clipPlay !== 'pending'
    return switched || !kicked
  }

  function silenceClips() {
    for (const audio of clips.values()) audio.pause()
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

  function pageNow(): Pick<CarMediaDiag, 'standalone' | 'activated'> {
    const read = <T>(f: () => T): T | undefined => {
      try {
        return f()
      } catch {
        return undefined
      }
    }
    return {
      standalone: read(() => host.matchMedia?.('(display-mode: standalone)').matches),
      activated: read(() => host.navigator?.userActivation?.hasBeenActive),
    }
  }

  return {
    get on() {
      return on
    },
    diag(): Readonly<CarMediaDiag> {
      return { ...diag, ...metadataNow(), ...pageNow(), ...mic?.diag(), on, elPaused: el?.paused, actions: { ...diag.actions } }
    },
    /** Starts the loop. Without a tap on the page yet, the browser refuses: call again
     * from a tap (synchronously in its handler). Returns once play() settled.
     * `switched`: the viewer just turned the switch on (a kick, with `kick` set). `tap`:
     * called in a tap (the microphone presets open it only in one). */
    start({ switched = false, tap = false }: { switched?: boolean; tap?: boolean } = {}): Promise<void> {
      on = true
      if (detached) return Promise.resolve()
      ours = false
      const audio = element()
      if (!MIC_MODE[preset]) loadClip() // ready for a pick; the microphone path fetches nothing
      const kickNow = kickDue(switched, tap)
      if (diag.play === 'pending') return Promise.resolve()
      if (!audio.paused) {
        // Kept playing from before (another layer): ours from now on. The real clip is
        // due at every tap until it played; the WAV kicks only on switching on.
        diag.play = 'ok'
        if (kickNow && (switched || preset === 'clip' || MIC_MODE[preset])) kick()
        assert()
        return Promise.resolve()
      }
      // Both play()s in this tap, the loop's first: nothing awaited before either.
      const started = play()
      if (kickNow) kick()
      return started
    },
    stop() {
      on = false
      ours = true
      clearTimers()
      el?.pause()
      silenceClips()
      mic?.releaseMic()
      resumeAfterKick = false
      handlers(false)
      if (session) session.metadata = null
      declare('none')
    },
    /** Debug (the settings sheet, Stats on): a new kick length, or the audible loop.
     * Plays it at once, synchronously in the tap that picked it, alongside the loop
     * (started too if it isn't playing yet). Without the experiment or switched off, it
     * is only remembered for later. */
    establish(p: KickPreset) {
      preset = p
      diag.kickLen = p
      mic?.releaseMic() // another pick: closed (a microphone pick opens it again below)
      if (p !== 'loop') clips.get('loop')?.pause() // leaving the audible loop: silent again
      if (p === 'clip') loadClip()
      if (!opts.kick || !on || detached) return
      ours = false
      const audio = element()
      if (audio.paused && diag.play !== 'pending') void play()
      kick(true) // a pick always plays it, even after it played on this page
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
      mic?.releaseMic() // its tracks live in the top page: stopped before the layer goes
      try {
        el?.pause()
        for (const [type, fn] of listeners) el?.removeEventListener(type, fn)
        silenceClips()
        for (const [audio, type, fn] of kickListeners) audio.removeEventListener(type, fn)
        for (const audio of clips.values()) host.url.revokeObjectURL?.(audio.src)
        kickListeners = []
        clips = new Map()
        if (diag.clipLoad === 'ready') diag.clipLoad = 'none' // its URL is gone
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
      if (preset === 'clip' && !clipDone) loadClip()
      if (on) void this.start()
    },
  }
}
