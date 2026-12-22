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
 * is left. "Use the microphone" under that switch (on by default) turns just this part
 * off: then car-buttons.ts never even makes a hold.
 *
 * Where: in the page that holds the media session (`carMediaHost`). Under Emby's layer
 * that's the top page (same origin), like the reference app, whose page holds both. (Chromium
 * would also allow it in our same-origin iframe, the policy's default being `self`; a
 * frame whose microphone is blocked gets NotAllowedError.) The tracks then live in the
 * top's realm, so leaving (Back, pagehide) must stop them before the layer goes.
 *
 * When: in a tap, synchronously (no await before the call), or, with the switch already
 * on, when the page loads and the permission reads 'granted', so no prompt can appear
 * (`openIfGranted`: every video is a new page, and without this the card stayed away until
 * the first tap). Any other permission (prompt, denied, unknown, no Permissions API) waits
 * for a tap. A failure is recorded by its error name; after a failure in a tap, taps of
 * this page don't ask again, only switching on does (and not even that when the browser
 * says the permission is denied). A failure at page load doesn't count: the first tap
 * still asks. No mediaDevices (an insecure context) is recorded as 'unavailable'. */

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
  let attempt = 0 // the call that counts: a stream from an earlier one is stopped at once
  let failed = false // the last call in a tap failed: taps don't ask again
  let loading = 0 // openIfGranted() calls, and what cancels them
  let loadAsked = false // the pending call was made at page load…
  let tapped: (() => void) | null = null // …and a tap came meanwhile: it asks if that fails
  let status: PermissionStatus | undefined
  let query = 0
  const diag: MicDiag = { micPerm: 'unknown', mic: 'none', micOpen: false }

  /** Settles once the permission is known ('unknown' when it can't be read). */
  async function readPermission(): Promise<void> {
    const mine = ++query
    let s: PermissionStatus | undefined
    try {
      s = await nav?.permissions?.query({ name: 'microphone' as PermissionName })
    } catch {
      // not a permission this browser can read
    }
    if (mine !== query) return // asked again meanwhile
    if (status) status.onchange = null
    status = s
    diag.micPerm = s?.state ?? 'unknown'
    if (s) s.onchange = () => (diag.micPerm = s.state)
  }
  let permission = readPermission()

  /** Stops every track. The one thing ever done with the stream. */
  function stopTracks(s: MediaStream) {
    for (const track of s.getTracks()) track.stop()
  }

  /** Close the microphone: every track stopped. Idempotent. */
  function releaseMic() {
    loading++
    tapped = null
    if (diag.mic === 'pending') {
      attempt++ // its stream is closed on arrival
      diag.mic = 'none' // and a new call needn't wait for it
    }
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
   * then). `atLoad`: no tap, so a failure doesn't stop the first one from asking.
   * Returns false when not asked. */
  function holdMic(onOpen?: () => void, atLoad = false): boolean {
    releaseMic()
    loadAsked = atLoad
    const devices = nav?.mediaDevices
    if (typeof devices?.getUserMedia !== 'function') {
      diag.mic = 'unavailable'
      failed = !atLoad
      return false
    }
    const mine = ++attempt
    diag.mic = 'pending'
    let asked: Promise<MediaStream>
    try {
      asked = devices.getUserMedia({ audio: true }) // nothing awaited before this
    } catch (e) {
      diag.mic = (e as Error)?.name || 'Error'
      failed = !atLoad
      return true
    }
    void Promise.resolve(asked).then(
      (s) => {
        if (mine !== attempt) return stopTracks(s) // released (or asked again) meanwhile: closed at once
        stream = s
        failed = false
        tapped = null
        diag.mic = 'ok'
        diag.micOpen = true
        diag.micOpenedAt = now()
        void readPermission()
        onOpen?.()
      },
      (e: unknown) => {
        if (mine !== attempt) return
        diag.mic = (e as Error)?.name || 'Error'
        failed = !atLoad
        void readPermission()
        tapped?.() // the tap that found this call pending
      },
    )
    return true
  }

  /** A tap may open it: not open or being asked, no tap failed on this page, and the
   * browser doesn't say the permission is denied. */
  function dueOnTap() {
    return !failed && diag.micPerm !== 'denied' && !stream && diag.mic !== 'pending'
  }

  return {
    holdMic,
    releaseMic,
    dueOnTap,
    /** The page loaded with the switch on: open it once the permission is known to be
     * granted, else leave it to a tap. Cancelled by releaseMic() and by a tap's holdMic(). */
    openIfGranted(onOpen?: () => void) {
      const mine = ++loading
      void permission.then(() => {
        if (mine === loading && diag.micPerm === 'granted' && dueOnTap()) holdMic(onOpen, true)
      })
    },
    /** A tap while the page-load call is still pending: should that fail, ask for the tap. */
    tapWhileAsked(onOpen?: () => void) {
      if (loadAsked && diag.mic === 'pending') tapped = () => holdMic(onOpen)
    },
    /** Switching on: asked again after a failure too, unless the browser says the
     * permission is denied (asking then would only fail again). */
    dueOnSwitch() {
      return diag.micPerm !== 'denied' && !stream && diag.mic !== 'pending'
    },
    /** Back from the back/forward cache: a new page, so taps may ask again, and the
     * permission is read again (it may have changed meanwhile). */
    newPage() {
      failed = false
      diag.micPerm = 'unknown'
      permission = readPermission()
    },
    get open() {
      return !!stream
    },
    diag(): Readonly<MicDiag> {
      return { ...diag }
    },
  }
}
