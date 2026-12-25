import { HttpError } from './api'

/** A video taken out of the list it was played from. */
export interface ListRemoval {
  /** What `undo` knows it by. */
  id: number | string
  /** The list's name, if the answer has it (else ListEnd.title). null: a private one without a name. */
  playlist_title?: string | null
  /** It went by itself because it was watched to the end, not by hand. */
  auto: boolean
}

/** What the end of a video played from a list says about that list: what was removed by
 * itself ("✓ Removed from … (watched)", Undo), or "Remove from … & play next".
 * `remove` and `undo` throw an HttpError with a reason when nothing changed. Any failure that
 * isn't an answer (isLost) leaves it unknown: the page says so, offers no Undo, and offers
 * removing again, so `remove` must be safe to ask twice. */
export interface ListEnd {
  videoTitle: string
  /** Removing by hand is offered: the viewer may change the list, and it doesn't go by itself. */
  offerRemove: boolean
  /** The list's name; undefined: not known (yet). null: a private one without a name. */
  title(): string | null | undefined
  remove(): Promise<ListRemoval>
  /** What removed this video just now, if anything did. Asked at the end, once the last
   * `report` has settled. */
  removed(): Promise<ListRemoval | null>
  undo(id: ListRemoval['id']): Promise<unknown>
  /** The source's words for one of its reasons, in the player's language (detectLang). */
  refusal?(reason: string): string | undefined
}

/** Not an answer of the server's: what the request did isn't known (as the app's
 * components/removal/words.ts has it, for the player's HttpError). */
export const isLost = (e: unknown) => !(e instanceof HttpError) || (!e.reason && (e.status >= 500 || e.status === 408))
