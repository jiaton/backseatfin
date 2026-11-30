const URL_IN_TEXT = /https?:\/\/\S+/i

/** The first http(s) link in some text (YouTube's Share sends "<title> <link>"). */
export function firstLink(text: string): string | undefined {
  return URL_IN_TEXT.exec(text)?.[0]
}

/** What a share target opening of /send carries: `url` when the sharing app fills it,
 * else `text` (YouTube puts the link there), else nothing. */
export function sharedText(params: URLSearchParams): string {
  return (params.get('url') || params.get('text') || '').trim()
}
