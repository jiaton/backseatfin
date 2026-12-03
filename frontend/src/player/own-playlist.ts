import {
  fetchTubeFollowing,
  fetchTubeRemovals,
  HttpError,
  removeFromTubePlaylist,
  type TubeRemoval,
  type TubeVideo,
  undoTubeRemoval,
} from './api'
import type { StringKey } from './i18n'

/** A list that is a playlist (`playlist:<id>`, or `shelf:<id>`: a followed one's home row). */
const PLAYLIST_LIST = /^(?:playlist|shelf):(.+)$/

/** What the end of a video from a list can say about the profile's own playlists
 * (Google, docs/google.md): the switch already removed it ("✓ Removed from … (watched)",
 * Undo), or, from an own playlist with the switch off, "Remove from … & play next". */
export interface ListEnd {
  videoTitle: string
  /** Removing by hand is offered: the list is one of the profile's own playlists and its
   * switch is off (on, the switch does it by itself). */
  offerRemove: boolean
  /** The playlist's name, once known (followed playlists only). null: a private one whose
   * name is gone until Google can read it again. */
  title(): string | null | undefined
  remove(): Promise<TubeRemoval>
  /** The video's removal, if any (ask after the last progress report: watching to the
   * end is what makes the switch remove it). Never fails: null. */
  removed(): Promise<TubeRemoval | null>
  undo(id: number): Promise<TubeRemoval>
}

type Api = {
  following: typeof fetchTubeFollowing
  removals: typeof fetchTubeRemovals
  remove: typeof removeFromTubePlaylist
  undo: typeof undoTubeRemoval
}
const API: Api = { following: fetchTubeFollowing, removals: fetchTubeRemovals, remove: removeFromTubePlaylist, undo: undoTubeRemoval }

/** For a video played from a list (`page` was asked with that list), else undefined. The
 * page knows whether the list is an own playlist from its own GET /videos/{id}?list=,
 * so nothing more is asked at the start but the name (from what the profile follows, a
 * local read), and only when the button will be offered. */
export function listEnd(list: string | undefined, page: TubeVideo, api: Api = API): ListEnd | undefined {
  if (!list) return undefined
  const playlistId = PLAYLIST_LIST.exec(list)?.[1]
  const videoId = page.video.id
  const offerRemove = Boolean(playlistId && page.list_owned && !page.list_remove_after_play)
  let name: string | null | undefined
  if (offerRemove) {
    api.following().then(
      (f) => (name = f.playlists.find((p) => p.id === playlistId)?.title),
      () => {},
    )
  }
  return {
    videoTitle: page.video.title,
    offerRemove,
    title: () => name,
    remove: () => api.remove(playlistId!, videoId),
    removed: () =>
      api.removals(videoId).then(
        (all) => {
          const live = all.filter((r) => r.state === 'pending' || r.state === 'done')
          return live.find((r) => r.playlist_id === playlistId) ?? live.find((r) => r.auto) ?? null
        },
        () => null,
      ),
    undo: (id) => api.undo(id),
  }
}

const REASONS: Record<string, StringKey> = {
  not_owned: 'rmNotOwned',
  reconnect: 'rmReconnect',
  not_connected: 'rmNotConnected',
  quota: 'rmQuota',
  not_found: 'rmNotFound',
}

/** Why changing the playlist failed, as a string key. */
export const removeErrorKey = (e: unknown): StringKey => (e instanceof HttpError && e.reason && REASONS[e.reason]) || 'rmFailed'
