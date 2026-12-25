// A source's own overlay (PlaybackSource.overlay): something it draws over the picture, say
// comments going by. The page gives it a box, the clock and its settings; it never touches the
// stream. With none, or with its switch off, nothing here runs.
import type { Lang } from './i18n'
import { createTimers, type Timers } from './timers'

/** One text for all languages, or one each, with English for the rest. */
export type OverlayText = string | ({ en: string } & Partial<Record<Lang, string>>)

export interface OverlayOption {
  /** Its name in `values`, and in the browser's storage after the overlay's `key`. */
  id: string
  /** A word or two. */
  label: OverlayText
  /** Up to three, or four with very short names: they share a row, beside the label. */
  choices: readonly { value: string; label: OverlayText }[]
  /** The value until the viewer picks one. */
  initial: string
}

/** The viewer's choice for each option, by its `id`. */
export type OverlayValues = Readonly<Record<string, string>>

/** CSS pixels. Height 0: there is no room now, and nothing shows. */
export interface OverlayBand {
  width: number
  height: number
}

/** What the page gives an overlay. */
export interface OverlayStage {
  /** Its box, cut off at the edges, and see-through for taps. Put anything in it. */
  el: HTMLElement
  lang: Lang
  /** The box's size now. */
  band(): OverlayBand
  values(): OverlayValues
  /** The video's position, in seconds. */
  time(): number
  /** Whether the clock runs: not while paused, ended or waiting for data. */
  playing(): boolean
  /** Whether the player's controls show. */
  controls(): boolean
  /** Timers that end with the overlay. */
  timers: Pick<Timers, 'every' | 'after'>
}

/** What the page tells an overlay. All but `stop` can be left out. */
export interface OverlayRun {
  /** Before each frame the browser draws, while the clock runs. */
  tick?(time: number): void
  /** The clock runs (again). */
  play?(): void
  /** It stands: paused, waiting for data, or at the end. */
  pause?(): void
  /** It jumped, also while paused (then there's no tick: draw this moment now). */
  seek?(time: number): void
  ended?(): void
  resize?(band: OverlayBand): void
  controls?(shown: boolean): void
  /** The viewer picked something in the settings sheet. */
  changed?(values: OverlayValues): void
  /** Switched off, or the player is left: let go of everything that isn't in the box or in the
   * stage's timers (requests, listeners). The box is emptied after it. */
  stop(): void
}

export interface Overlay {
  /** Where the browser keeps the switch and, after a ":", each option. Start it with your
   * extension's name: "example:words". */
  readonly key: string
  /** Its switch in the settings sheet, off until the viewer turns it on. */
  readonly label: OverlayText
  readonly note?: OverlayText
  readonly options?: readonly OverlayOption[]
  /** The switch is on and the picture's size is known. */
  start(stage: OverlayStage): OverlayRun
}

export const overlayText = (text: OverlayText, lang: Lang) => (typeof text === 'string' ? text : (text[lang] ?? text.en))

/** Less than this isn't worth drawing in. */
const MIN_BAND = 32

export type Box = { x: number; y: number; width: number; height: number }
export interface BandInput {
  /** The player's box, which the picture is fitted into. */
  box: Box
  /** The picture's own size. */
  videoWidth: number
  videoHeight: number
  /** Where the top bar ends, the middle buttons begin and the captions begin. */
  topBar: number
  buttons: number
  captions?: number
}

/** The free part of the picture: under the top bar, over the middle buttons, and never in the
 * black bars. The same whether the controls show or not, so nothing jumps when they come. */
export function bandOf({ box, videoWidth, videoHeight, topBar, buttons, captions = Infinity }: BandInput): Box {
  const scale = Math.min(box.width / videoWidth, box.height / videoHeight)
  const [width, height] = [videoWidth * scale, videoHeight * scale]
  const [left, over] = [box.x + (box.width - width) / 2, box.y + (box.height - height) / 2]
  const x = Math.ceil(left)
  const y = Math.ceil(Math.max(over, topBar))
  const bottom = Math.floor(Math.min(over + height, buttons, captions))
  return { x, y, width: Math.max(0, Math.floor(left + width) - x), height: bottom - y < MIN_BAND ? 0 : bottom - y }
}

/** The player element, as far as it's needed here. */
export type OverlayVideo = EventTarget &
  Pick<HTMLMediaElement, 'paused' | 'ended' | 'readyState' | 'currentTime'> & { buffering: boolean; videoWidth: number; videoHeight: number }

export interface OverlayPage {
  video: OverlayVideo
  /** Its `userinactive` attribute: the controls are hidden (unless paused). */
  controller: HTMLElement
  lang: Lang
  /** Where things are now, without the picture's size. */
  measure(): Omit<BandInput, 'videoWidth' | 'videoHeight'>
}

const stored = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const store = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // remembered for this page only
  }
}

export function createOverlayLayer(overlay: Overlay, { video, controller, lang, measure }: OverlayPage) {
  const el = document.createElement('div')
  el.className = 'cm-overlay'
  el.setAttribute('aria-hidden', 'true')
  el.hidden = true

  let on = stored(overlay.key) === '1'
  let values: OverlayValues = Object.fromEntries(
    (overlay.options ?? []).map(({ id, choices, initial }) => {
      const kept = stored(`${overlay.key}:${id}`)
      return [id, choices.some((c) => c.value === kept) ? kept! : initial]
    }),
  )
  let end = () => {} // of what runs now
  let tellValues = () => {}
  let newCaptions = () => {}

  /** From the switch or the page's start until switched off or left. */
  function begin() {
    end()
    const heard = new AbortController()
    const timers = createTimers()
    let run: OverlayRun | undefined
    let frame = 0
    let playing = false
    let shown = true
    let size = { videoWidth: 0, videoHeight: 0 }
    let captions = Infinity
    let band: Box = { x: 0, y: 0, width: 0, height: 0 }

    const finish = () => {
      end = tellValues = newCaptions = () => {}
      heard.abort()
      watcher.disconnect()
      cancelAnimationFrame(frame)
      timers.hold()
      const last = run
      run = undefined
      try {
        last?.stop()
      } catch (e) {
        console.error('overlay', e)
      }
      el.replaceChildren()
      el.hidden = true
    }
    /** The overlay's own code: when it fails, it goes, and the video plays on. */
    const guarded = (call: () => void) => {
      try {
        call()
      } catch (e) {
        console.error('overlay', e)
        finish()
      }
    }
    const tell = (call: (to: OverlayRun) => void) => run && guarded(() => call(run!))

    const place = () => {
      const now = bandOf({ ...measure(), ...size, captions })
      const same = now.width === band.width && now.height === band.height
      if (same && now.x === band.x && now.y === band.y) return
      band = now
      Object.assign(el.style, { left: `${now.x}px`, top: `${now.y}px`, width: `${now.width}px`, height: `${now.height}px` })
      el.hidden = !now.height
      if (!same) tell((to) => to.resize?.({ width: now.width, height: now.height }))
    }
    const tick = () => {
      frame = requestAnimationFrame(tick)
      tell((to) => to.tick!(video.currentTime))
    }
    const clock = () => {
      const runs = !video.paused && video.readyState >= 4 && !video.buffering
      if (!run || runs === playing) return
      playing = runs
      cancelAnimationFrame(frame)
      tell((to) => (runs ? to.play?.() : to.pause?.()))
      if (playing && run?.tick) frame = requestAnimationFrame(tick)
    }
    /** The picture's size comes with the first frame, and can change with a new stream. While
     * there is no stream it's 0: the last one holds. */
    const look = () => {
      const { videoWidth, videoHeight } = video
      const changed = Boolean(videoWidth && videoHeight) && (videoWidth !== size.videoWidth || videoHeight !== size.videoHeight)
      if (changed) {
        size = { videoWidth, videoHeight }
        captions = Infinity
      }
      if (!size.videoWidth) return
      // Many rows of captions can reach up here. It stays that small, so that it doesn't
      // change with every line.
      const top = Math.min(captions, measure().captions ?? Infinity)
      if (changed || top < captions) {
        captions = top
        place()
        if (heard.signal.aborted) return // it failed in `resize`: it stays away
      }
      if (!run) {
        guarded(() => {
          run = overlay.start(stage)
        })
        clock()
      }
    }
    const controls = () => {
      const now = !controller.hasAttribute('userinactive') || video.paused
      if (now === shown) return
      shown = now
      tell((to) => to.controls?.(now))
    }
    const stage: OverlayStage = {
      el,
      lang,
      band: () => ({ width: band.width, height: band.height }),
      values: () => values,
      time: () => video.currentTime,
      playing: () => playing,
      controls: () => shown,
      timers: {
        every: (ms, call) => timers.every(ms, () => guarded(call)),
        after: (ms, call) => timers.after(ms, () => guarded(call)),
      },
    }

    const watcher = new MutationObserver(controls)
    watcher.observe(controller, { attributes: true, attributeFilter: ['userinactive'] })
    const listen = (to: EventTarget, type: string, heed: () => void) => to.addEventListener(type, heed, { signal: heard.signal })
    let jumped = false
    let over = video.ended
    listen(video, 'seeking', () => (jumped = true)) // the new time comes with the next timeupdate
    listen(video, 'timeupdate', () => {
      look()
      if (!jumped) return
      jumped = false
      over = false
      tell((to) => to.seek?.(video.currentTime))
    })
    listen(video, 'play', () => {
      if (!over) return
      over = false // played again: from the start, with no seek
      tell((to) => to.seek?.(video.currentTime))
    })
    for (const type of ['play', 'playing', 'waiting', 'pause', 'seeked', 'error']) {
      listen(video, type, () => {
        controls()
        clock()
      })
    }
    listen(video, 'ended', () => {
      over = true
      clock()
      tell((to) => to.ended?.())
    })
    /** The whole band again, until captions reach up into it. */
    const whole = () => {
      captions = Infinity
      if (size.videoWidth) place()
    }
    listen(window, 'resize', whole)
    end = finish
    newCaptions = whole
    tellValues = () => tell((to) => to.changed?.(values))
    controls()
    look()
  }

  return {
    el,
    get on() {
      return on
    },
    get values() {
      return values
    },
    switch(to: boolean) {
      on = to
      store(overlay.key, to ? '1' : null)
      if (to) begin()
      else end()
    },
    pick(id: string, value: string) {
      values = { ...values, [id]: value }
      store(`${overlay.key}:${id}`, value)
      tellValues()
    },
    /** Captions were turned off, or others picked: the old ones' rows don't count any more. */
    captionsChanged: () => newCaptions(),
    /** The page is shown (again). */
    start() {
      if (on) begin()
    },
    /** The player is left. */
    stop: () => end(),
  }
}
