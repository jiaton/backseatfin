const URL_IN_TEXT = /https?:\/\/\S+/i

/** The first http(s) link in some text (YouTube's Share sends "<title> <link>"). */
export function firstLink(text: string): string | undefined {
  return URL_IN_TEXT.exec(text)?.[0]
}

/** The most the server takes (SendIn.url). */
export const MAX_SENT = 2000

/** Shared text as it's sent: longer than the server takes, only the links in it are, as
 * many as fit. */
export function sendable(text: string): string {
  if (text.length <= MAX_SENT) return text
  // A link ends where the server says it does (inbox/links.py): before Chinese text, too.
  const links: string[] = text.match(/https?:\/\/[!-~]+/gi) ?? []
  return links.reduce((sent, link) => (sent.length + 1 + link.length <= MAX_SENT ? `${sent} ${link}`.trim() : sent), '')
}

/** What a share target opening of /send carries. Apps put the link in `url`, `text`
 * (YouTube) or even `title`: every one with a link in it, else the first that says anything. */
export function sharedText(params: URLSearchParams): string {
  const given = ['url', 'text', 'title'].map((k) => (params.get(k) ?? '').trim()).filter(Boolean)
  const links = given.filter(firstLink)
  // A link that another field repeats is there once.
  const once = links.filter((s, i) => !links.some((o, j) => j !== i && o.includes(s) && (o !== s || j < i)))
  return once.join(' ') || given[0] || ''
}
