// Shared start-up for the car player: read the hand-off, pick who transcodes, mount.
import { YOUTUBE_BLOCKED } from '@/lib/api/blocked'

import { fetchTubeNext, fetchTubeVideo, HttpError } from './api'
import { pickEngine } from './engines/detect'
import { currentT, mountPlayer, showMessage } from './page'
import { readPlayerParams, readTubeParams } from './params'
import type { PlaybackSource } from './source'
import { createBackseatfinSource } from './sources/backseatfin'
import { requestSession } from './hosted'
import { createServerSource, type MediaServer, ServerError, serverRoot } from './sources/mediaserver'
import type { EndedVideo } from './list-end'
import { takeOver } from './next-now'
import { createYoutubeSource } from './sources/youtube'
import { loadTranscoder, saveTranscoder, prefersBackseatfin } from './transcoder'
import { listEnd, listEndFor } from './own-playlist'
import { createEndToast, offerNext } from './up-next'

const BACKEND_PROBE_MS = 2000

/** Whether the optional BackseatFin server answers next to the player (/car/health on
 * the Emby car host). Without it, the media server transcodes, which is the default. */
async function backendAvailable(): Promise<boolean> {
  try {
    const response = await fetch('health', { cache: 'no-store', signal: AbortSignal.timeout(BACKEND_PROBE_MS) })
    return response.ok && ((await response.json()) as { status?: string }).status === 'ok'
  } catch {
    return false
  }
}

/** `backend`: look for the BackseatFin server (Emby's car host may have one; the
 * Jellyfin plugin never does). */
export async function startPlayer(server: MediaServer, { backend = false } = {}) {
  const root = serverRoot(window.location.pathname)
  const params = readPlayerParams(window.location.search, root)
  if (!params) return showMessage('noItem', server, {}, `${root}/web/`)
  // Hosted on another origin (GitHub Pages): the server is params.server, the session
  // comes from its page, and there's no BackseatFin server next to us.
  const hosted = params.server ? { base: params.server, credentials: await requestSession(params.server) } : undefined
  const home = `${hosted?.base ?? root}/web/`
  try {
    const [engine, hasBackend] = await Promise.all([pickEngine(), backend && !hosted ? backendAvailable() : false])
    if (engine !== 'webcodecs' && !hasBackend) return showMessage(window.isSecureContext ? 'needsWebCodecs' : 'needsHttps', server, {}, home)
    const pref = loadTranscoder()
    // The media server's item says whether it's HDR (which 'auto' sends to our server).
    let source: PlaybackSource | null = engine === 'webcodecs' ? await createServerSource(server, params.item, root, hosted) : null
    if (hasBackend && prefersBackseatfin(pref, Boolean(source?.item.dolbyVisionOnly), engine)) source = await createBackseatfinSource(params.item, engine)
    mountPlayer(source!, params, {
      transcoder: hasBackend
        ? {
            value: pref,
            pick: (next, at) => {
              saveTranscoder(next)
              // A different source, so a fresh page: the same film, where it was, with
              // the same tracks (both sources number tracks the way Emby does).
              const q = new URLSearchParams(window.location.search)
              q.set('t', String(Math.floor(at.t)))
              for (const k of ['audio', 'sub'] as const) {
                if (at[k] == null) q.delete(k)
                else q.set(k, String(at[k]))
              }
              window.location.replace(`${window.location.pathname}?${q}`)
            },
          }
        : undefined,
    })
  } catch (e) {
    const status = e instanceof ServerError || e instanceof HttpError ? e.status : 0
    if (status === 401) showMessage('signedOut', server, {}, home)
    // A fetch the browser refused outright: from GitHub Pages to a private address, that's
    // Chrome's private network protection.
    else if (hosted && e instanceof TypeError) showMessage('hostedBlocked', server, {}, home)
    else showMessage('loadFailed', server, { detail: String(e) }, home)
  }
}

/** A YouTube video from our own app (play?yt=…): our server extracts and streams it. */
export async function startTube() {
  const server = 'YouTube'
  const params = readTubeParams(window.location.search)
  if (!params) return showMessage('noItem', server, {}, '/')
  const list = params.list
  // The next video of the list it was started from: same list, back to its page.
  const upNext = list
    ? async () => {
        const next = await fetchTubeNext(list, params.item)
        if (!next) return null
        const back = `/v/${encodeURIComponent(next.id)}?${new URLSearchParams({ list })}`
        const q = new URLSearchParams({ yt: next.id, t: String(Math.floor(next.position_seconds ?? 0)), back, list })
        const href = `/play?${q}`
        return {
          title: next.title,
          href,
          play: () => window.location.replace(href),
          // Its details as its own page asks for them: the server extracts the video and keeps it.
          prepare: () => fetchTubeVideo(next.id, list),
        }
      }
    : undefined
  const endedBefore = (ended: EndedVideo) => listEndFor(list, ended)
  try {
    // Asked with the list: the answer says whether it's one of the profile's own playlists.
    const source = await createYoutubeSource(params.item, await pickEngine(), list)
    mountPlayer(source, params, { upNext, listEnd: listEnd(list, source.page), listEndFor: endedBefore })
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 0
    if (status === 401) return showMessage('signedOut', server, {}, '/')
    const page =
      e instanceof HttpError && e.reason === YOUTUBE_BLOCKED
        ? showMessage('errBlocked', server, {}, '/', () => window.location.reload())
        : showMessage('loadFailed', server, { detail: e instanceof Error ? e.message : String(e) }, '/')
    // What the video before had to say about its list, if it played on at once.
    const ended = takeOver()
    const before = ended && endedBefore(ended)
    if (before) document.body.append(createEndToast(currentT(), before).el)
    // E.g. a video taken down since it was added: the rest of the list still plays.
    if (upNext) void offerNext(page, currentT(), upNext)
  }
}
