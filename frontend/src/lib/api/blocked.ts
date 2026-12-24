import type { components } from './schema' // types only: the player imports this too

/** YouTube's bot check stopped the server (503, or the stream's close reason): it comes
 * and goes, so a button to try again, never a retry by itself. */
export const YOUTUBE_BLOCKED: components['schemas']['TubeBlockedDetail']['reason'] = 'youtube_blocked'

/** Any source's "blocked for now" (`<something>_blocked`), handled like YouTube's. */
export const isBlockedReason = (reason: string | null | undefined) => /^[a-z0-9_]+_blocked$/.test(reason ?? '')
