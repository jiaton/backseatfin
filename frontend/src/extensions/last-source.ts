// The source last picked in the source switch, kept in this browser: opening the app starts there.
import { sources } from 'virtual:bsf-extensions'

import { takeReturn } from '@/player/returning'

const KEY = 'backseatfin:source'

/** By its id, never its path: what's stored is only ever looked up in this build's list. */
export function rememberSource(id: string): void {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    // Storage is off or full: the app opens on YouTube.
  }
}

function lastSourceHome(): string | undefined {
  try {
    const id = localStorage.getItem(KEY)
    return sources.find((s) => s.id === id)?.homePath
  } catch {
    return undefined
  }
}

/** The app was just opened (an address typed, a bookmark, the installed app's icon), not
 * reloaded, gone back to, or reached from another page of ours. */
function justOpened(): boolean {
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  if (entry && entry.type !== 'navigate') return false
  return !document.referrer.startsWith(`${window.location.origin}/`)
}

/** Called once at start (main.tsx), before anything renders: the app opened at a bare "/"
 * goes to the home of the source last picked, in place of "/". Any other address stays. */
export function startAtLastSource(): void {
  const fromPlayer = takeReturn() // first: it's about this start, whatever the address
  const { pathname, search, hash } = window.location
  if (pathname !== '/' || search || hash || fromPlayer || !justOpened()) return
  const home = lastSourceHome()
  if (home) window.history.replaceState(window.history.state, '', home)
}
