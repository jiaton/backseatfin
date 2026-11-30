/** Invite codes: 8 characters (no 0/O/1/I/L), shown XXXX-XXXX. An invite link is
 * https://<host>/join#XXXX-XXXX: the code is in the fragment, which never reaches a
 * server, a proxy log or a Referer. */

export const CODE_LENGTH = 8
const ALPHABET = /[^23456789ABCDEFGHJKMNPQRSTUVWXYZ]/g

/** What was typed or pasted, as the code's characters: case, dashes and spaces dropped. */
export const normalizeCode = (text: string) => text.toUpperCase().replace(ALPHABET, '').slice(0, CODE_LENGTH)

export const formatCode = (code: string) => (code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code)

let fromLink = ''

/** Called first thing at start (main.tsx), before anything renders or fetches: on /join,
 * keep the code from the fragment and take the fragment out of the address bar (and so
 * out of history, bookmarks and screenshots). */
export function takeInviteFromUrl(loc: Location = window.location, history: History = window.history): void {
  fromLink = ''
  if (loc.pathname !== '/join' || !loc.hash) return
  fromLink = normalizeCode(decodeURIComponent(loc.hash.slice(1)))
  history.replaceState(history.state, '', loc.pathname + loc.search)
}

/** The code the /join link carried ('' if none). */
export const inviteFromLink = () => fromLink
