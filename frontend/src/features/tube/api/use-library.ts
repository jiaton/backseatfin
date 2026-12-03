import { hashKey, type QueryKey, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '@/lib/api/client'

import { needsGoogleSettings } from '../lib/google-errors'
import type { Home, PlaylistPage } from '../types'
import { tubeKeys } from './keys'

export function useHome() {
  return useQuery({
    queryKey: tubeKeys.home,
    queryFn: () => unwrap(api.GET('/api/tube/home')),
  })
}

function useInvalidate() {
  const qc = useQueryClient()
  // Home, channel and video pages all show follow state.
  return (except?: QueryKey) =>
    qc.invalidateQueries({
      queryKey: tubeKeys.all,
      predicate: (q) => q.queryKey[1] !== 'search' && !(except && hashKey(q.queryKey) === hashKey(except)),
    })
}

export function useFollow(channelId: string) {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (follow: boolean) =>
      follow
        ? unwrap(api.PUT('/api/tube/channels/{channel_id}/follow', { params: { path: { channel_id: channelId } } }))
        : unwrap(api.DELETE('/api/tube/channels/{channel_id}/follow', { params: { path: { channel_id: channelId } } })),
    onSuccess: () => invalidate(),
  })
}

export function useFollowing() {
  return useQuery({
    queryKey: tubeKeys.following,
    queryFn: () => unwrap(api.GET('/api/tube/following')),
  })
}

/** The profile's own playlists on YouTube, private ones too. Google refusing the sign-in
 * is news to Settings' Google card: it reads its status again. */
export function useOwnPlaylists(enabled: boolean) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: tubeKeys.own,
    queryFn: () =>
      unwrap(api.GET('/api/google/playlists')).catch((e) => {
        if (needsGoogleSettings(e)) void qc.invalidateQueries({ queryKey: ['google'] })
        throw e
      }),
    enabled,
    retry: false, // the server's answer says why, and asking again costs quota
  })
}

/** Follow or unfollow a playlist. Unfollowed, its page isn't read again: the server no
 * longer shows a private one, and the page has the button to follow it again. */
export function useFollowPlaylist(playlistId: string) {
  const qc = useQueryClient()
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (follow: boolean) =>
      follow
        ? unwrap(api.PUT('/api/tube/playlists/{playlist_id}/follow', { params: { path: { playlist_id: playlistId } } }))
        : unwrap(api.DELETE('/api/tube/playlists/{playlist_id}/follow', { params: { path: { playlist_id: playlistId } } })),
    onSuccess: (_, follow) => {
      if (follow) return invalidate()
      qc.setQueryData<PlaylistPage>(tubeKeys.playlist(playlistId), (p) => p && { ...p, following: false })
      return invalidate(tubeKeys.playlist(playlistId))
    },
  })
}

/** Thrown when a pasted link is neither a playlist nor a channel. */
export class NotFollowableLinkError extends Error {}

/** Follow whatever a pasted link points at: a playlist (a home row) or a channel. */
export function useFollowLink() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: async (url: string): Promise<{ kind: 'playlist' | 'channel'; title: string | null }> => {
      const link = await unwrap(api.GET('/api/tube/link', { params: { query: { url } } })).catch(() => null)
      if (link?.kind === 'playlist') {
        const p = await unwrap(api.PUT('/api/tube/playlists/{playlist_id}/follow', { params: { path: { playlist_id: link.id } } }))
        return { kind: 'playlist', title: p.title }
      }
      if (link?.kind === 'channel') {
        const c = await unwrap(api.PUT('/api/tube/channels/{channel_id}/follow', { params: { path: { channel_id: link.id } } }))
        return { kind: 'channel', title: c.name }
      }
      throw new NotFollowableLinkError()
    },
    onSuccess: () => invalidate(),
  })
}

/** Take a video off "continue watching" until it's played again. It disappears at once;
 * the home screen is read again afterwards either way. */
export function useHideContinue() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (videoId: string) =>
      unwrap(api.POST('/api/tube/history/{video_id}/hide', { params: { path: { video_id: videoId } } })),
    onMutate: async (videoId) => {
      await qc.cancelQueries({ queryKey: tubeKeys.home })
      qc.setQueryData<Home>(tubeKeys.home, (h) => h && { ...h, continue_watching: h.continue_watching.filter((v) => v.id !== videoId) })
    },
    onSettled: () => qc.invalidateQueries({ queryKey: tubeKeys.home }),
  })
}
