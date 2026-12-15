/** The video's position and length for the car's media card, on the host page's Media
 * Session. Without it the card's progress bar follows the only media element there is,
 * our 10 s loop, over and over (car-buttons.ts).
 *
 * The browser moves the bar on by itself from {position, playbackRate}, so this is set
 * only when something changes (start, seek, pause, waiting for data, and whenever the
 * session is set again), never per frame. playbackState stays 'playing' while the video
 * is paused (the card needs that), so a paused bar has to be held still here. Measured in
 * Chromium 153 by what it publishes outside the page (MPRIS):
 * - playbackRate 0 throws a TypeError, as the spec says, and the old value runs on;
 * - a tiny rate is accepted and the published position doesn't move;
 * - setting the same position every second at rate 1 makes it jitter by up to a second.
 * Hence HOLD_RATE.
 *
 * Live, or a length not known (yet): an infinite duration, the spec's value for media
 * with no end. Clearing the state instead would bring the 10 s loop's bar back. */

/** Moves the bar 4 ms in an hour: still, but not the 0 that throws. */
export const HOLD_RATE = 1e-6

export interface VideoPosition {
  position: number
  duration: number
  /** The picture is moving: not paused, and not waiting for data. */
  moving: boolean
}

/** The last thing done to the position state, for the stats panel: the value set,
 * 'cleared', the error's name, 'unavailable' (no setPositionState here), or 'unset'. */
export type PositionDiag = Required<MediaPositionState> | 'unset' | 'cleared' | 'unavailable' | (string & {})

/** A value setPositionState always accepts: 0 ≤ position ≤ duration, rate not 0. */
export function positionState({ position, duration, moving }: VideoPosition): Required<MediaPositionState> {
  const length = duration > 0 ? duration : Number.POSITIVE_INFINITY // NaN and 0 too
  const at = Number.isFinite(position) ? Math.max(0, Math.min(position, length)) : 0
  return { duration: length, position: at, playbackRate: moving ? 1 : HOLD_RATE }
}

/** Sets and clears it on `session`; never throws. */
export function createPositionReporter(session: MediaSession | undefined) {
  let last: PositionDiag = 'unset'
  function apply(state: Required<MediaPositionState> | null) {
    if (typeof session?.setPositionState !== 'function') {
      last = 'unavailable'
      return
    }
    try {
      if (state) session.setPositionState(state)
      else session.setPositionState()
      last = state ?? 'cleared'
    } catch (e) {
      last = (e as Error)?.name || 'Error'
    }
  }
  return {
    set: (video: VideoPosition) => apply(positionState(video)),
    clear: () => apply(null),
    get last() {
      return last
    },
  }
}
