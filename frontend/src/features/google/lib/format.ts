/** Where Settings' Google card is: the QR in the car points a phone here. */
export const GOOGLE_ANCHOR = 'google'

/** "Dec 1": when an account was connected. */
export const shortDate = (iso: string | null | undefined, lang: string) =>
  iso ? new Date(iso).toLocaleDateString(lang, { month: 'short', day: 'numeric' }) : ''
