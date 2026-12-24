import { useQueryClient } from '@tanstack/react-query'

import type { RemoveSeveralSource, VideoList } from '@/components/removal'
import { api, errorReason, unwrap } from '@/lib/api/client'

import type { Batch, PlaylistPage, VideoCard } from '../types'
import { tubeKeys } from './keys'

/** Remove several videos from one of the profile's own playlists, and put that batch
 * back, for `useRemoveSeveral`. The page on screen changes by what the server says it did:
 * read again at once, YouTube could still answer with the old list. Only when a request
 * failed (perhaps halfway: a lost connection) is it read again. */
export function usePlaylistBatch(page: PlaylistPage): RemoveSeveralSource<VideoCard, Batch> {
  const qc = useQueryClient()
  const playlistId = page.playlist.id
  const key = tubeKeys.playlist(playlistId)
  const params = { path: { playlist_id: playlistId } }
  return {
    list: listOf(page),
    change: async (update) => {
      await qc.cancelQueries({ queryKey: key })
      qc.setQueryData<PlaylistPage>(key, (now) => now && withList(now, update(listOf(now))))
      void qc.invalidateQueries({ queryKey: tubeKeys.home })
    },
    remove: (ids) => unwrap(api.POST('/api/tube/playlists/{playlist_id}/items/remove', { params, body: { video_ids: ids } })),
    undo: (batch) => unwrap(api.POST('/api/tube/removals/batches/{batch_id}/undo', { params: { path: { batch_id: batch.batch_id } } })),
    progress: () => unwrap(api.GET('/api/tube/playlists/{playlist_id}/batch', { params })),
    reread: () => {
      void qc.invalidateQueries({ queryKey: key })
      void qc.invalidateQueries({ queryKey: tubeKeys.home })
    },
    onError: (e) => {
      const reason = errorReason(e)
      // Google said no before anything changed; not the account's after all: the buttons go.
      if (!reason || reason === 'not_owned') void qc.invalidateQueries({ queryKey: key })
      if (reason === 'reconnect' || reason === 'not_connected') void qc.invalidateQueries({ queryKey: ['google'] })
    },
  }
}

const listOf = (page: PlaylistPage): VideoList<VideoCard> => ({ videos: page.videos, finished: page.finished })

function withList(page: PlaylistPage, list: VideoList<VideoCard>): PlaylistPage {
  const count = page.playlist.video_count
  return {
    ...page,
    ...list,
    playlist: { ...page.playlist, video_count: count == null ? count : count + list.videos.length - page.videos.length },
  }
}
