import { ApiError, errorReason, isGatewayError } from '@/lib/api/client'
import type { Key, T } from '@/lib/i18n'
import { fill } from '@/player/i18n'

/** A source's words for one of its reasons (an `ApiError`'s, a batch result's), in the app's
 * language. */
export interface ReasonWords {
  /** A sentence, when nothing changed: "Couldn't reach Google. Try again in a moment." */
  text: string
  /** A few words, for "3 couldn't be removed (…)". */
  short: string
  /** A page of the app where the viewer can do something about it ("Open Settings"). */
  settings?: string
  /** Nothing more can be changed today: an Undo it stopped isn't offered again. */
  overForToday?: boolean
}

/** By the reason's code. One that isn't here is said without a reason. */
export type Reasons = Readonly<Record<string, ReasonWords | undefined>>

/** A source's own texts for where the app says "playlist" (a folder, say), in the viewer's
 * language: whole texts, because the word changes with the sentence. One left out is the app's. */
export interface ListWords {
  /** The button of the choosing bar: "Remove from playlist ({n})". Keep it short. */
  removeSelected?: string
  /** "Back in the playlist: {n}" */
  restored?: string
  /** "Couldn't change the playlist: {message}" */
  changeFailed?: string
  /** "No answer came from the server: the video may be back in the playlist." */
  undoLost?: string
}

const KEYS = { removeSelected: 'removeSelected', batchRestored: 'restored', listChangeFailed: 'changeFailed', undoLost: 'undoLost' } as const satisfies Partial<Record<Key, keyof ListWords>>

/** The app's texts, with the source's own where it has them. */
export const withWords = (t: T, words: ListWords = {}): T => (key, vars = {}) => {
  const own = Object.hasOwn(KEYS, key) ? words[KEYS[key as keyof typeof KEYS]] : undefined
  return own ? fill(own, vars) : t(key, vars)
}

/** Not an answer of the source's: the connection dropped, or something on the way gave up.
 * What the request did isn't known. */
export const isLost = (error: unknown) => !(error instanceof ApiError) || isGatewayError(error) || (error.status >= 500 && !error.reason)

/** The source's words for why it failed, if it has any. */
export const reasonOf = (reasons: Reasons, error: unknown) => {
  const reason = errorReason(error)
  return reason !== undefined && Object.hasOwn(reasons, reason) ? reasons[reason] : undefined
}

/** Why changing a list failed, in a sentence. */
export const errorText = (t: T, reasons: Reasons, error: unknown, words?: ListWords) =>
  reasonOf(reasons, error)?.text ?? withWords(t, words)('listChangeFailed', { message: error instanceof Error ? error.message : String(error) })
