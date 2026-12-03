import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, errorReason, unwrap } from '@/lib/api/client'

import type { Following, OwnPlaylist } from '../types'
import { tubeKeys } from './keys'

/** A playlist's "Remove videos after watching" switch. Google says it isn't the
 * account's (`not_owned`): the row turns into "not yours" at once, and the list is read
 * again. Google needs (re)connecting: everything is read again, so Settings' Google card
 * says so. */
export function useRemoveAfterPlay(playlistId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (enabled: boolean) =>
      unwrap(
        api.PUT('/api/tube/playlists/{playlist_id}/remove-after-play', {
          params: { path: { playlist_id: playlistId } },
          body: { enabled },
        }),
      ),
    onSuccess: (playlist) => {
      qc.setQueryData<Following>(tubeKeys.following, (f) => f && { ...f, playlists: f.playlists.map((p) => (p.id === playlist.id ? playlist : p)) })
      qc.setQueryData<OwnPlaylist[]>(tubeKeys.own, (own) =>
        own?.map((p) => (p.playlist_id === playlist.id ? { ...p, remove_after_play: playlist.remove_after_play } : p)),
      )
    },
    onError: (e) => {
      const reason = errorReason(e)
      if (reason === 'not_owned') {
        qc.setQueryData<Following>(
          tubeKeys.following,
          (f) => f && { ...f, playlists: f.playlists.map((p) => (p.id === playlistId ? { ...p, owned: false, remove_after_play: false } : p)) },
        )
        void qc.invalidateQueries({ queryKey: tubeKeys.following })
        void qc.invalidateQueries({ queryKey: tubeKeys.own })
      } else if (reason === 'reconnect' || reason === 'not_connected') void qc.invalidateQueries()
    },
  })
}

/** What shows a playlist's videos: home's shelves and the playlist's page. */
function useInvalidateLists() {
  const qc = useQueryClient()
  return (playlistId: string) =>
    Promise.all([
      qc.invalidateQueries({ queryKey: tubeKeys.home }),
      qc.invalidateQueries({ queryKey: tubeKeys.playlist(playlistId) }),
    ])
}

/** Remove a video from one of the profile's own playlists, on YouTube too (by hand,
 * with Undo). On an error nothing changed. */
export function useRemoveFromPlaylist() {
  const invalidate = useInvalidateLists()
  return useMutation({
    mutationFn: ({ playlistId, videoId }: { playlistId: string; videoId: string }) =>
      unwrap(
        api.DELETE('/api/tube/playlists/{playlist_id}/items/{video_id}', {
          params: { path: { playlist_id: playlistId, video_id: videoId } },
        }),
      ),
    onSuccess: (removal) => invalidate(removal.playlist_id),
  })
}

/** Put a removed video back where it was. */
export function useUndoRemoval() {
  const invalidate = useInvalidateLists()
  return useMutation({
    mutationFn: (removalId: number) =>
      unwrap(api.POST('/api/tube/removals/{removal_id}/undo', { params: { path: { removal_id: removalId } } })),
    onSuccess: (removal) => invalidate(removal.playlist_id),
  })
}
