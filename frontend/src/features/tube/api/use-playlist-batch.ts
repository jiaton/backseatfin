import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef } from 'react'

import { api, errorReason, unwrap } from '@/lib/api/client'

import { summarize, withoutVideos, withVideosBack } from '../lib/batch'
import type { Batch, PlaylistPage } from '../types'
import { tubeKeys } from './keys'

const PROGRESS_MS = 1000

/** How far the server is with the batch running on this playlist: asked while `running`,
 * and when its answer was `lost`, until the server says it's over (null). */
export function useBatchProgress(playlistId: string, running: boolean, lost: boolean) {
  return useQuery({
    queryKey: tubeKeys.batch(playlistId),
    queryFn: () => unwrap(api.GET('/api/tube/playlists/{playlist_id}/batch', { params: { path: { playlist_id: playlistId } } })),
    enabled: (query) => running || (lost && query.state.data !== null),
    refetchInterval: PROGRESS_MS,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  }).data
}

/** Remove several videos from one of the profile's own playlists, and put that batch
 * back. The page on screen changes by what the server says it did, video by video: read
 * again at once, YouTube could still answer with the old list. Only when a request
 * failed (perhaps halfway: a lost connection) is it read again. */
export function usePlaylistBatch(playlistId: string) {
  const qc = useQueryClient()
  const key = tubeKeys.playlist(playlistId)
  const before = useRef<PlaylistPage | undefined>(undefined)

  const apply = async (change: (page: PlaylistPage) => PlaylistPage) => {
    await qc.cancelQueries({ queryKey: key })
    qc.setQueryData<PlaylistPage>(key, (page) => page && change(page))
    void qc.invalidateQueries({ queryKey: tubeKeys.home })
  }
  const onError = (e: unknown) => {
    const reason = errorReason(e)
    // Google said no before anything changed; not the account's after all: the buttons go.
    if (!reason || reason === 'not_owned') void qc.invalidateQueries({ queryKey: key })
    if (reason === 'reconnect' || reason === 'not_connected') void qc.invalidateQueries({ queryKey: ['google'] })
  }

  const remove = useMutation({
    mutationFn: (videoIds: string[]) =>
      unwrap(
        api.POST('/api/tube/playlists/{playlist_id}/items/remove', {
          params: { path: { playlist_id: playlistId } },
          body: { video_ids: videoIds },
        }),
      ),
    onSuccess: (batch: Batch) => {
      before.current = qc.getQueryData<PlaylistPage>(key)
      return apply((page) => withoutVideos(page, summarize(batch).done))
    },
    onError,
  })
  const undo = useMutation({
    mutationFn: (batch: Batch) =>
      unwrap(api.POST('/api/tube/removals/batches/{batch_id}/undo', { params: { path: { batch_id: batch.batch_id } } })),
    onSuccess: (batch: Batch) => {
      const old = before.current
      return apply((page) => (old ? withVideosBack(page, old, summarize(batch).done) : page))
    },
    onError,
  })
  const reread = useCallback(() => {
    void qc.invalidateQueries({ queryKey: tubeKeys.playlist(playlistId) })
    void qc.invalidateQueries({ queryKey: tubeKeys.home })
  }, [qc, playlistId])
  return { remove, undo, reread }
}
