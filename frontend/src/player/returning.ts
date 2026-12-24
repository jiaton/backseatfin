/** The player tells the app that it's coming back to it (its "back" is a page load), for this
 * tab's next start of the app. The referrer says it too, but not behind a proxy that sends
 * `Referrer-Policy: no-referrer`. */
const KEY = 'backseatfin:returning'

export function markReturn(): void {
  try {
    sessionStorage.setItem(KEY, '1')
  } catch {
    // No storage: the referrer has to do.
  }
}

/** Whether the player left that word. It counts once. */
export function takeReturn(): boolean {
  try {
    const marked = sessionStorage.getItem(KEY) !== null
    sessionStorage.removeItem(KEY)
    return marked
  } catch {
    return false
  }
}
