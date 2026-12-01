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

/** The loop as a 16-bit mono WAV. */
export function toneWav(): Blob {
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
  return new Blob([buf], { type: 'audio/wav' })
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })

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
  /** navigator.mediaSession exists. */
  session: boolean
  /** The page runs inside another page (Emby's layer). */
  framed: boolean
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

export function createCarButtons(player: CarButtonsPlayer, now: () => number = Date.now) {
  const session = globalThis.navigator?.mediaSession
  let el: HTMLAudioElement | null = null
  let on = false
  let ours = false // a pause we asked for (switching off), not the car's
  let replayTimer: ReturnType<typeof setTimeout> | undefined
  const replayTimes: number[] = []
  const diag: CarMediaDiag = {
    on: false,
    session: !!session,
    framed: (() => {
      try {
        return globalThis.top !== globalThis.self
      } catch {
        return true
      }
    })(),
    play: 'none',
    tries: 0,
    actions: {},
    state: 'unset',
    carPauses: 0,
    replays: 0,
  }

  const toggle = () => (player.paused() ? player.play() : player.pause())

  function element() {
    if (el) return el
    el = document.createElement('audio')
    el.loop = true
    el.volume = 1
    el.muted = false
    el.src = URL.createObjectURL(toneWav())
    el.addEventListener('play', () => (diag.lastPlayAt = now()))
    el.addEventListener('pause', () => {
      diag.lastPauseAt = now()
      if (ours || !on) return
      // The car pausing the element itself is a press of its button too.
      diag.carPauses++
      toggle()
      replayLater()
    })
    return el
  }

  function replayLater() {
    const t = now()
    while (replayTimes.length && t - replayTimes[0] >= REPLAY_WINDOW_MS) replayTimes.shift()
    if (replayTimes.length >= REPLAY_MAX || replayTimer !== undefined) return
    replayTimes.push(t)
    replayTimer = setTimeout(() => {
      replayTimer = undefined
      if (!on || !el?.paused) return
      diag.replays++
      play()
    }, REPLAY_DELAY_MS)
  }

  async function describe() {
    if (!session) return
    const info = { title: player.title, artist: player.artist, album: player.album ?? '' }
    session.metadata = new MediaMetadata(info)
    const blob = await player.artwork?.().catch(() => null)
    // A data: URL: the browser loads it by itself, and no token goes into a URL.
    const art = blob && (await dataUrl(blob).catch(() => null))
    if (art && on) session.metadata = new MediaMetadata({ ...info, artwork: [{ src: art }] })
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
    if (!on || !el || el.paused || diag.play !== 'ok') return
    handlers(true)
    declare('playing')
    void describe()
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
        if (!on) {
          ours = true
          audio.pause()
          return
        }
        assert()
      },
      (e: unknown) => {
        diag.play = (e as Error)?.name || 'Error'
      },
    )
  }

  // Another media element on the page stopping may have taken the session: take it back.
  const reclaim = (e: Event) => {
    if (e.target !== el && e.target instanceof HTMLMediaElement) assert()
  }
  globalThis.document?.addEventListener('ended', reclaim, true)
  globalThis.document?.addEventListener('pause', reclaim, true)

  return {
    get on() {
      return on
    },
    diag(): Readonly<CarMediaDiag> {
      return { ...diag, on, elPaused: el?.paused, actions: { ...diag.actions } }
    },
    /** Starts the loop. Without a tap on the page yet, the browser refuses: call again
     * from a tap (synchronously in its handler). Returns once play() settled. */
    start(): Promise<void> {
      on = true
      ours = false
      const audio = element()
      if (!audio.paused || diag.play === 'pending') return Promise.resolve()
      return play()
    },
    stop() {
      on = false
      ours = true
      clearTimeout(replayTimer)
      replayTimer = undefined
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
  }
}
