/** "Dec 1": when a chat was connected. */
export const shortDate = (iso: string | null | undefined, lang: string) =>
  iso ? new Date(iso).toLocaleDateString(lang, { month: 'short', day: 'numeric' }) : ''
