/** "Share link": the phone's share sheet where there is one, else copy the link. Returns
 * what happened, for the page to say so. */
export async function shareOrCopy(data: { title: string; text: string; url: string }): Promise<'shared' | 'copied' | 'failed'> {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share(data)
      return 'shared'
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'shared' // closed the sheet: nothing to say
    }
  }
  return (await copyText(data.url)) ? 'copied' : 'failed'
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false // no clipboard (plain http, or refused): the page shows the text to copy by hand
  }
}
