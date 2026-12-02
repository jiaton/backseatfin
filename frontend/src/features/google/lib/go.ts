/** A top-level navigation away from the app (Google's consent page). Its own module so
 * tests can replace it (jsdom can't navigate). */
export function goTo(url: string) {
  window.location.assign(url)
}
