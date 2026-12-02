/** The car media buttons' microphone: open it, hold it, close it, and nothing else.
 *
 * WHAT THIS DOES WITH THE MICROPHONE, PLAINLY: it asks the browser for a microphone stream
 * (`getUserMedia({ audio: true })`) and later stops every track of it. That is all. The
 * stream is never read, never attached to an element (no `srcObject`), never given to an
 * AudioContext, MediaRecorder, WebRTC or anything else, never processed, and nothing
 * about it is sent anywhere: this module has no network code. The only things kept are
 * the stream object (so its tracks can be stopped) and, for the stats panel, the result's
 * name and when it opened and closed.
 *
 * Why: the Tesla shows its media card (and sends its play/pause buttons) only while the
 * page captures the microphone. Every sound-only attempt failed, and so did opening it for
 * 2 s (car-buttons.ts header). So with the "Car media buttons" switch on, the microphone
 * is held open for as long as the switch is on, and closed when it goes off or the page
 * is left.
 *
 * Where: in the page that holds the media session (`carMediaHost`). Under Emby's layer
 * that's the top page (same origin), like the reference app, whose page holds both. (Chromium
 * would also allow it in our same-origin iframe, the policy's default being `self`; a
 * frame whose microphone is blocked gets NotAllowedError.) The tracks then live in the
 * top's realm, so leaving (Back, pagehide) must stop them before the layer goes.
 *
 * The call is synchronous in the tap (no await before it). A failure is recorded by its
 * error name and not tried again on taps of this page, only on switching on (and not even
 * then when the browser says the permission is denied). No mediaDevices (an insecure
 * context) is recorded as 'unavailable'. */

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
  let attempt = 0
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

  /** Open the microphone, synchronously in the caller's tap, and hold it until
   * releaseMic(). `onOpen` runs once granted (the caller re-asserts its media session
   * then). Returns false when not asked. */
  function holdMic(onOpen?: () => void): boolean {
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
        diag.mic = 'ok'
        diag.micOpen = true
        diag.micOpenedAt = now()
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
    /** A tap may open it: not open or being asked, it hasn't failed on this page, and the
     * browser doesn't say the permission is denied. */
    dueOnTap() {
      return !failed && diag.micPerm !== 'denied' && !stream && diag.mic !== 'pending'
    },
    /** Switching on: asked again after a failure too, unless the browser says the
     * permission is denied (asking then would only fail again). */
    dueOnSwitch() {
      return diag.micPerm !== 'denied' && !stream && diag.mic !== 'pending'
    },
    /** Back from the back/forward cache: a new page, so taps may ask again. */
    newPage() {
      failed = false
    },
    get open() {
      return !!stream
    },
    diag(): Readonly<MicDiag> {
      return { ...diag }
    },
  }
}
