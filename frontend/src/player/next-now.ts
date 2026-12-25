// "Play next at once": at the end of a video the next one starts without the Up next card.
// It is a page of its own, so what the card would have said about the list goes along in this
// tab's storage and shows there (up-next.ts: createEndToast).
import type { EndedVideo, ListEnd } from './list-end'

export const NEXT_NOW_KEY = 'backseatfin:next-now'
const ENDED_KEY = 'backseatfin:ended'
/** Older than this, it isn't about the video before this one any more. */
const ENDED_FOR_MS = 60_000
/** The next video is asked for, and made ready, this long before the end. */
export const PREPARE_BEFORE_S = 20

export function loadNextNow(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(NEXT_NOW_KEY) === '1'
  } catch {
    return false
  }
}

export function saveNextNow(on: boolean, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage) {
  try {
    if (on) storage?.setItem(NEXT_NOW_KEY, '1')
    else storage?.removeItem(NEXT_NOW_KEY)
  } catch {
    // remembered for this page only
  }
}

/** For the page at `next` only. false: it can't be kept. */
export function handOver(next: string, id: string, list: ListEnd): boolean {
  const ended: EndedVideo = { id, videoTitle: list.videoTitle, offerRemove: list.offerRemove, title: list.title() }
  try {
    const page = new URL(next, window.location.href).href
    sessionStorage.setItem(ENDED_KEY, JSON.stringify({ page, at: Date.now(), ended }))
    return true
  } catch {
    return false
  }
}

/** What the video before handed over to this very page, once. Any other page drops it: it may
 * be playing from another list, and removing would then take the video out of that one. */
export function takeOver(): EndedVideo | undefined {
  try {
    const kept = JSON.parse(sessionStorage.getItem(ENDED_KEY) ?? 'null') as { page: string; at: number; ended: EndedVideo } | null
    sessionStorage.removeItem(ENDED_KEY)
    return kept && kept.page === window.location.href && Date.now() - kept.at < ENDED_FOR_MS ? kept.ended : undefined
  } catch {
    return undefined
  }
}
