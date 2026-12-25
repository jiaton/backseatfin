import { HttpError } from './api'

/** A video taken out of the list it was played from. */
export interface ListRemoval {
  /** What `undo` knows it by. */
  id: number | string
  /** The name of the list it went from. Give it when that can be another list than the one the
   * video was played from; without it, that one's (ListEnd.title). null: a private one without a name. */
  listTitle?: string | null
  /** It went by itself because it was watched to the end, not by hand. */
  auto: boolean
}

/** A source's own texts for where the player says "playlist" (a folder, say), in its language. */
export interface ListEndWords {
  /** The list without its name, in "Remove from … & play next": "the playlist". */
  theList?: string
  /** One whose name is null: "Private playlist". */
  privateList?: string
  /** "Couldn't change the playlist. Try again later." */
  changeFailed?: string
  /** "No answer came from the server: the video may be back in the playlist." */
  undoLost?: string
}

/** What the end of a video played from a list says about that list: what was removed by
 * itself ("✓ Removed from … (watched)", Undo), or "Remove from … & play next".
 * `remove` and `undo` throw an HttpError with a reason when nothing changed. Any failure that
 * isn't an answer (isLost) leaves it unknown: the page says so and keeps the button, so that the
 * viewer can ask again. So both must be safe to ask twice. */
export interface ListEnd {
  /** This and offerRemove are read once, when the player starts; title() is asked anew. */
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
  /** When the list isn't a playlist. One left out is the player's. */
  words?: ListEndWords
}

/** The video that ended just before this one, for its list's part on this one's page ("Play next
 * at once": there was no card to show it on). */
export interface EndedVideo extends Pick<ListEnd, 'videoTitle' | 'offerRemove'> {
  /** Its PlayerItem.id. */
  id: string
  /** The list's name, as it was known then (ListEnd.title). */
  title?: string | null
}

/** Not an answer of the server's: what the request did isn't known (as the app's
 * components/removal/words.ts has it, for the player's HttpError). */
export const isLost = (e: unknown) => !(e instanceof HttpError) || (!e.reason && (e.status >= 500 || e.status === 408))
