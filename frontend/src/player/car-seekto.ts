/** The car's `seekto`: a real seek (the card's bar), or its "previous" button?
 *
 * In the car the first press of "previous" did nothing and the second worked (1.7.x,
 * 2026-12-22). The likely reason, not yet seen in the car's own log: the car now knows how
 * far in we are (car-position.ts), and like a music player it takes the first press as
 * "restart this track", a `seekto` 0, which had no handler. Obeying it would throw the
 * viewer back to the start of the film, so a lone `seekto` ~0 from well into the video
 * is taken as the −10 s the button stands for.
 *
 * Told apart from dragging the bar: a drag sends `fastSeek`, or a series of different
 * times shortly after each other. Repeated ~0s are repeated presses, not a drag. What's
 * misread is one tap on the very left end of the car's bar: it goes back 10 s instead of
 * to the start, and the player's own bar still does that. */

/** A target below this is "the start". */
const START_S = 1
/** Further in than this, a jump to the start is taken as "previous". */
const DEEP_S = 15
/** A `seekto` this soon after one of a drag belongs to the drag. */
const SCRUB_MS = 2000

/** Remembers the drag going on; one per page. Returns whether this `seekto` is a
 * "previous" press. `position` undefined = not known: always a real seek. */
export function createRestartDetector() {
  let scrubAt = Number.NEGATIVE_INFINITY
  return (d: Pick<MediaSessionActionDetails, 'seekTime' | 'fastSeek'>, position: number | undefined, now: number): boolean => {
    const toStart = (d.seekTime ?? 0) < START_S
    const scrubbing = !!d.fastSeek || !toStart || now - scrubAt < SCRUB_MS
    if (scrubbing) scrubAt = now
    return !scrubbing && position !== undefined && position > DEEP_S
  }
}
