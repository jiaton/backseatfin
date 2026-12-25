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
import type { EndedVideo, ListEnd, ListRemoval } from './list-end'

export type { ListEnd }

/** A list that is a playlist (`playlist:<id>`, or `shelf:<id>`: a followed one's home row). */
const PLAYLIST_LIST = /^(?:playlist|shelf):(.+)$/

type Api = {
  following: typeof fetchTubeFollowing
  removals: typeof fetchTubeRemovals
  remove: typeof removeFromTubePlaylist
  undo: typeof undoTubeRemoval
}
const API: Api = { following: fetchTubeFollowing, removals: fetchTubeRemovals, remove: removeFromTubePlaylist, undo: undoTubeRemoval }

const removalOf = ({ id, playlist_title, auto }: TubeRemoval): ListRemoval => ({ id, listTitle: playlist_title, auto })

/** What the end of a YouTube video says about the profile's own playlists (Google,
 * docs/google.md): the switch already removed it, or, with the switch off, removing by hand.
 * For a video played from a list (`page` was asked with that list), else undefined. The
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
  return { ...listEndFor(list, { id: videoId, videoTitle: page.video.title, offerRemove }, api)!, title: () => name }
}

/** The same for the video that ended just before this one, in the same list. */
export function listEndFor(list: string | undefined, ended: EndedVideo, api: Api = API): ListEnd | undefined {
  if (!list) return undefined
  const playlistId = PLAYLIST_LIST.exec(list)?.[1]
  const videoId = ended.id
  return {
    videoTitle: ended.videoTitle,
    offerRemove: ended.offerRemove,
    title: () => ended.title,
    remove: () => api.remove(playlistId!, videoId).then(removalOf),
    removed: () =>
      api.removals(videoId).then(
        (all) => {
          const live = all.filter((r) => r.state === 'pending' || r.state === 'done')
          const removal = live.find((r) => r.playlist_id === playlistId) ?? live.find((r) => r.auto)
          return removal ? removalOf(removal) : null
        },
        () => null,
      ),
    undo: (id: number) => api.undo(id),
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
