/** EXPERIMENT (car media card, last try): open the microphone, and nothing else.
 *
 * WHAT THIS DOES WITH THE MICROPHONE, PLAINLY: it asks the browser for a microphone stream
 * (`getUserMedia({ audio: true })`) and later stops every track of it. That is all. The
 * stream is never read, never attached to an element (no `srcObject`), never given to an
 * AudioContext, MediaRecorder, WebRTC or anything else, never processed, and nothing
 * about it is sent anywhere: this module has no network code. The only things kept are
 * the stream object (so its tracks can be stopped) and, for the stats panel, the result's
 * name and when it opened and closed.
 *
 * Why: muxtower's media card in the car appears only in its Live mode, which holds the
 * microphone while it holds the media session. Every sound-only attempt here failed
 * (car-buttons.ts header). So with the "Mic (2 s)" or "Mic (hold)" choice the switch also
 * opens the microphone: for 2 s, or for as long as the switch is on.
 *
 * Where: in the page that holds the media session (`carMediaHost`). Under Emby's layer
 * that's the top page (same origin), like muxtower, whose page holds both. (Chromium
 * would also allow it in our same-origin iframe, the policy's default being `self`; a
 * frame whose microphone is blocked gets NotAllowedError.) The tracks then live in the
 * top's realm, so leaving (Back, pagehide) must stop them before the layer goes.
 *
 * The call is synchronous in the tap (no await before it). A failure is recorded by its
 * error name and not tried again on taps, only on an explicit pick. No mediaDevices (an
 * insecure context) is recorded as 'unavailable'. */

export type MicMode = '2s' | 'hold'

/** Open for this long in '2s' mode, then every track stopped. */
export const MIC_BRIEF_MS = 2000

export interface MicDiag {
  /** The microphone permission, read in the host page: granted, denied, prompt, or unknown. */
  micPerm: 'granted' | 'denied' | 'prompt' | 'unknown'
  /** The last getUserMedia: not tried, waiting, ok, the error name, or 'unavailable'. */
  mic: 'none' | 'pending' | 'ok' | 'unavailable' | string
  micOpen: boolean
  /** When it last opened / closed (ms, Date.now()). */
  micOpenedAt?: number
  micClosedAt?: number
}

/** The host page's navigator (Emby's top page under the layer, else this one). */
export type MicNavigator = Pick<Navigator, 'mediaDevices' | 'permissions'> | undefined

/** The microphone, opened and closed, and nothing else (see the header). */
export function createMicHold(nav: MicNavigator, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now
  /** The open stream: kept ONLY to stop its tracks. Never read. */
  let stream: MediaStream | null = null
  let want = false // a stream that arrives while this is false is stopped at once
  let briefTimer: ReturnType<typeof setTimeout> | undefined
  let attempt = 0
  let openedOnce = false
  let failed = false // the last call failed: taps don't ask again
  const diag: MicDiag = { micPerm: 'unknown', mic: 'none', micOpen: false }

  function readPermission() {
    try {
      const q = nav?.permissions?.query({ name: 'microphone' as PermissionName })
      void q?.then(
        (s) => {
          diag.micPerm = s.state
          s.onchange = () => (diag.micPerm = s.state)
        },
        () => (diag.micPerm = 'unknown'),
      )
    } catch {
      diag.micPerm = 'unknown'
    }
  }
  readPermission()

  /** Stops every track. The one thing ever done with the stream. */
  function stopTracks(s: MediaStream) {
    for (const track of s.getTracks()) track.stop()
  }

  /** Close the microphone: every track stopped. Idempotent. */
  function releaseMic() {
    want = false
    clearTimeout(briefTimer)
    briefTimer = undefined
    if (!stream) return
    const s = stream
    stream = null
    try {
      stopTracks(s)
    } catch {
      // the host page went first
    }
    diag.micOpen = false
    diag.micClosedAt = now()
  }

  /** Open the microphone, synchronously in the caller's tap. `onOpen` runs once granted
   * (the caller re-asserts its media session then). Returns false when not asked. */
  function holdMic(mode: MicMode, onOpen?: () => void): boolean {
    releaseMic()
    const devices = nav?.mediaDevices
    if (typeof devices?.getUserMedia !== 'function') {
      diag.mic = 'unavailable'
      failed = true
      return false
    }
    const mine = ++attempt
    want = true
    diag.mic = 'pending'
    let asked: Promise<MediaStream>
    try {
      asked = devices.getUserMedia({ audio: true }) // nothing awaited before this
    } catch (e) {
      diag.mic = (e as Error)?.name || 'Error'
      failed = true
      want = false
      return true
    }
    void Promise.resolve(asked).then(
      (s) => {
        if (mine !== attempt || !want) {
          stopTracks(s) // released (or asked again) meanwhile: closed at once
          if (mine === attempt) diag.mic = 'ok'
          return
        }
        stream = s
        failed = false
        openedOnce = true
        diag.mic = 'ok'
        diag.micOpen = true
        diag.micOpenedAt = now()
        if (mode === '2s') briefTimer = setTimeout(releaseMic, MIC_BRIEF_MS)
        readPermission()
        onOpen?.()
      },
      (e: unknown) => {
        if (mine !== attempt) return
        diag.mic = (e as Error)?.name || 'Error'
        failed = true
        want = false
        readPermission()
      },
    )
    return true
  }

  return {
    holdMic,
    releaseMic,
    /** A tap may open it: not open or waiting, it never failed on this page, and it hasn't
     * opened yet (once per page) unless `again` (switching on in 'hold' mode). */
    dueOnTap(again: boolean) {
      if (failed || stream || diag.mic === 'pending') return false
      return !openedOnce || again
    },
    /** An explicit pick: always, unless the browser says the permission is denied. */
    dueOnPick() {
      return diag.micPerm !== 'denied'
    },
    get open() {
      return !!stream
    },
    diag(): Readonly<MicDiag> {
      return { ...diag }
    },
  }
}
