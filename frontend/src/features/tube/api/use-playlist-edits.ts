import { useQueryClient } from '@tanstack/react-query'

import { api, errorReason, unwrap } from '@/lib/api/client'

import type { Following, OwnPlaylist, Removal } from '../types'
import { tubeKeys } from './keys'

/** Sets a playlist's "Remove videos after watching" switch. Google says it isn't the
 * account's (`not_owned`): the row turns into "not yours" at once, and the list is read
 * again. Google needs (re)connecting: everything is read again, so Settings' Google card
 * says so. */
export function useSetRemoveAfterPlay(playlistId: string) {
  const qc = useQueryClient()
  return async (enabled: boolean) => {
    try {
      const playlist = await unwrap(
        api.PUT('/api/tube/playlists/{playlist_id}/remove-after-play', {
          params: { path: { playlist_id: playlistId } },
          body: { enabled },
        }),
      )
      qc.setQueryData<Following>(tubeKeys.following, (f) => f && { ...f, playlists: f.playlists.map((p) => (p.id === playlist.id ? playlist : p)) })
      qc.setQueryData<OwnPlaylist[]>(tubeKeys.own, (own) =>
        own?.map((p) => (p.playlist_id === playlist.id ? { ...p, remove_after_play: playlist.remove_after_play } : p)),
      )
    } catch (e) {
      const reason = errorReason(e)
      if (reason === 'not_owned') {
        qc.setQueryData<Following>(
          tubeKeys.following,
          (f) => f && { ...f, playlists: f.playlists.map((p) => (p.id === playlistId ? { ...p, owned: false, remove_after_play: false } : p)) },
        )
        void qc.invalidateQueries({ queryKey: tubeKeys.following })
        void qc.invalidateQueries({ queryKey: tubeKeys.own })
      } else if (reason === 'reconnect' || reason === 'not_connected') void qc.invalidateQueries()
      throw e
    }
  }
}

/** Remove a video from one of the profile's own playlists, on YouTube too (by hand), and put
 * it back where it was. On an error nothing changed. What shows a playlist's videos (home's
 * shelves and the playlist's page) is read again. */
export function usePlaylistRemoval() {
  const qc = useQueryClient()
  const changed = async (removal: Removal) => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: tubeKeys.home }),
      qc.invalidateQueries({ queryKey: tubeKeys.playlist(removal.playlist_id) }),
    ])
    return removal
  }
  return {
    remove: (playlistId: string, videoId: string) =>
      unwrap(
        api.DELETE('/api/tube/playlists/{playlist_id}/items/{video_id}', {
          params: { path: { playlist_id: playlistId, video_id: videoId } },
        }),
      ).then(changed),
    undo: (removal: Removal) =>
      unwrap(api.POST('/api/tube/removals/{removal_id}/undo', { params: { path: { removal_id: removal.id } } })).then(changed),
  }
}
